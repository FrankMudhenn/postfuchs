import '@testing-library/jest-dom/vitest'
import {
  aiModelSchema,
  type AiCostOverview,
  type AiModelList,
  type AiSettings,
  type AiSettingsPatch,
  type AnalysisPolicyPatch,
} from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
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
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { SaveNoticeProvider } from '@/components/save-notice'
import { aiSettingsKey } from '@/lib/ai-settings'
import { createQueryClient } from '@/lib/query-client'
import { createAiSettingsServer } from '@/test-support/ai-settings-server'
import { SettingsPage } from './settings'
import { servedInOrder } from '@/test-support/served-in-order'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const settings: AiSettings = {
  revision: 4,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 0 },
  analysisReady: true,
  waitingDocuments: 0,
  keyProblem: null,
  analysisHold: null,
  changed: null,
  providers: {
    anthropic: {
      model: 'claude-opus-5-5',
      defaultModel: 'claude-opus-5-5',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'WXYZ',
      keyRevision: 2,
      keyChanged: { at: '2026-11-22T04:00:00.000Z', by: 'Zora.Test' },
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

type Request = { path: string; method: string; body?: unknown }

// The household language on the same page; a test may let it fail.
let household: () => Response | Promise<Response> = () =>
  Response.json({ language: 'de' })
afterEach(() => {
  household = () => Response.json({ language: 'de' })
})

/** Stands in for the server: settings, costs and model lists. */
function renderPage(
  models: Record<string, AiModelList | 'hang' | 'error'>,
  current: AiSettings | ((path: string) => AiSettings) | 'error' = settings,
  costs: AiCostOverview = {
    currency: 'USD',
    priceListAsOf: '2026-11-28',
    months: [],
  },
  save?: (request: Request) => Response | Promise<Response>,
  check?: () => Promise<Response>,
) {
  const requests: Request[] = []
  let saved = typeof current === 'object' ? current : settings
  vi.stubGlobal(
    'fetch',
    servedInOrder((async (input, init) => {
      const path = String(input)
      const method = init?.method ?? 'GET'
      const request = {
        path,
        method,
        body: init?.body
          ? (JSON.parse(String(init.body)) as unknown)
          : undefined,
      }
      requests.push(request)
      if (path === '/api/auth/session') {
        return Response.json({
          account: { id: 1, username: 'zora.test', displayName: 'Zora.Test' },
          setupRequired: false,
          csrfToken: 'test-token',
          timeZone: 'Europe/Berlin',
          sourceUrl: 'https://example.org/mein-fork',
        })
      }
      if (path === '/api/settings/ai/costs') return Response.json(costs)
      if (path === '/api/settings/household') return household()
      if (
        path === '/api/settings/ai/keys/anthropic/check' &&
        method === 'POST' &&
        check
      )
        return check()
      const provider = /^\/api\/settings\/ai\/models\/(\w+)$/u.exec(path)?.[1]
      if (provider !== undefined) {
        const answer = models[provider]
        if (answer === 'hang') return new Promise<Response>(() => undefined)
        if (answer === 'error' || answer === undefined)
          return Response.json({ message: 'Fehler' }, { status: 500 })
        return Response.json(answer)
      }
      if (current === 'error')
        return Response.json(
          { message: 'Einstellungen nicht erreichbar' },
          { status: 500 },
        )
      const writing = method === 'PUT' || method === 'PATCH'
      if (writing && save) return save(request)
      if (typeof current === 'function') return Response.json(current(path))
      if (writing && path === '/api/settings/ai') {
        const { activeProvider, models } = request.body as AiSettingsPatch
        saved = {
          ...saved,
          revision: saved.revision + 1,
          activeProvider: activeProvider ?? saved.activeProvider,
          providers: {
            anthropic: {
              ...saved.providers.anthropic,
              model: models?.anthropic ?? saved.providers.anthropic.model,
            },
            openai: {
              ...saved.providers.openai,
              model: models?.openai ?? saved.providers.openai.model,
            },
          },
        }
      }
      if (writing && path === '/api/settings/ai/analysis') {
        const { automatic, delayMinutes } = request.body as AnalysisPolicyPatch
        saved = {
          ...saved,
          revision: saved.revision + 1,
          analysis: {
            automatic: automatic ?? saved.analysis.automatic,
            delayMinutes: delayMinutes ?? saved.analysis.delayMinutes,
          },
        }
      }
      return Response.json(saved)
    }) satisfies typeof fetch),
  )
  return { requests, ...mountPage() }
}

function mountPage() {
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
  return { client, user: userEvent.setup() }
}

function optionTexts(select: HTMLElement) {
  return within(select)
    .getAllByRole('option')
    .map((option) => option.textContent)
}

it('loads and saves the analysis policy independently of the provider selection', async () => {
  const { user, requests } = renderPage(
    {},
    {
      ...settings,
      analysis: { automatic: false, delayMinutes: 45 },
    },
  )
  const section = within(
    await screen.findByRole('region', { name: 'Wann Briefe an die KI gehen' }),
  )
  const automatic = within(
    section.getByRole('radiogroup', {
      name: 'Briefe automatisch analysieren',
    }),
  )
  const on = automatic.getByRole('radio', { name: 'An' })
  const off = automatic.getByRole('radio', { name: 'Aus' })
  const delay = section.getByRole('spinbutton', {
    name: 'Wartezeit vor der Analyse (Minuten)',
  })
  expect(off).toBeChecked()
  expect(delay).toBeEnabled()
  expect(delay).toHaveValue(45)
  expect(delay).toHaveAttribute('min', '0')
  expect(delay).toHaveAttribute('max', '10080')
  expect(
    section.getByText(/Kein Brief geht von selbst an die KI/u),
  ).toBeVisible()

  const provider = screen.getByRole('radio', { name: 'OpenAI (ChatGPT)' })
  await user.click(provider)
  expect(
    await screen.findByText('Gespeichert: Briefe gehen an OpenAI (ChatGPT).'),
  ).toBeVisible()
  await user.click(on)
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
  expect(delay).toBeEnabled()
  await user.clear(delay)
  await user.type(delay, '90')
  await user.click(section.getByRole('button', { name: 'Speichern' }))

  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 90 Minuten.',
    ),
  ).toBeVisible()
  expect(on).toBeChecked()
  expect(delay).toBeEnabled()
  expect(delay).toHaveValue(90)
  expect(provider).toBeChecked()
  expect(
    requests.filter(({ method }) => method === 'PUT' || method === 'PATCH'),
  ).toEqual([
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { activeProvider: 'openai' },
    },
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { automatic: true, ifRevision: 5 },
    },
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { delayMinutes: 90 },
    },
  ])
})

async function analysisFields() {
  const section = within(
    await screen.findByRole('region', { name: 'Wann Briefe an die KI gehen' }),
  )
  const automatic = within(
    section.getByRole('radiogroup', {
      name: 'Briefe automatisch analysieren',
    }),
  )
  return {
    on: automatic.getByRole('radio', { name: 'An' }),
    off: automatic.getByRole('radio', { name: 'Aus' }),
    delay: section.getByRole('spinbutton', {
      name: 'Wartezeit vor der Analyse (Minuten)',
    }),
    save: section.getByRole('button', { name: 'Speichern' }),
    discard: section.getByRole('button', { name: 'Änderungen verwerfen' }),
  }
}

it('saves automatic analysis while checking the saved key', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage(
    {},
    undefined,
    undefined,
    undefined,
    () => reply.promise,
  )
  const { on, off } = await analysisFields()
  const keySection = screen
    .getByRole('heading', { name: /^Schlüssel für Anthropic/u })
    .closest('section')!
  const check = within(keySection).getByRole('button', {
    name: 'Verbindung prüfen',
  })
  await user.click(check)

  try {
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: '/api/settings/ai/keys/anthropic/check',
        method: 'POST',
        body: undefined,
      }),
    )
    expect(on).toBeChecked()
    await user.click(off)
    await waitFor(() =>
      expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
        {
          path: '/api/settings/ai/analysis',
          method: 'PATCH',
          body: { automatic: false },
        },
      ]),
    )
    expect(check).toHaveAttribute('aria-busy', 'true')
    expect(
      await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
    ).toBeVisible()
  } finally {
    reply.resolve(
      Response.json({ result: 'ok', message: 'Verbindung geprüft.' }),
    )
  }
  expect(await screen.findByText('Verbindung geprüft.')).toBeVisible()
})

function containsNode(value: unknown, seen = new WeakSet<object>()): boolean {
  if (value instanceof Node) return true
  if (typeof value !== 'object' || value === null || seen.has(value))
    return false
  seen.add(value)
  return Object.values(value).some((entry) => containsNode(entry, seen))
}

it('keeps the button and the unsaved replacement key out of mutation variables', async () => {
  const reply = Promise.withResolvers<Response>()
  const { client, user } = renderPage(
    {},
    undefined,
    undefined,
    undefined,
    () => reply.promise,
  )
  const section = (
    await screen.findByRole('heading', { name: /^Schlüssel für Anthropic/u })
  ).closest('section')!
  const check = within(section).getByRole('button', {
    name: 'Verbindung prüfen',
  })
  await user.type(
    within(section).getByLabelText('Neuer Schlüssel'),
    'sk-ant-erfunden-ersatz-1234567890',
  )
  await user.click(check)

  try {
    await waitFor(() => expect(check).toHaveAttribute('aria-busy', 'true'))
    const mutations = client.getMutationCache().getAll()
    expect(mutations).toHaveLength(1)
    for (const {
      state: { variables },
    } of mutations) {
      expect(containsNode(variables)).toBe(false)
      expect(JSON.stringify(variables) ?? '').not.toContain(
        'sk-ant-erfunden-ersatz-1234567890',
      )
    }
  } finally {
    reply.resolve(
      Response.json({ result: 'ok', message: 'Verbindung geprüft.' }),
    )
  }
  expect(await screen.findByText('Verbindung geprüft.')).toBeVisible()
})

it('keeps the saved delay when automatic analysis is turned off with a half-entered delay', async () => {
  const { user, requests } = renderPage(
    {},
    {
      ...settings,
      analysis: { automatic: true, delayMinutes: 15 },
    },
  )
  const { off, delay } = await analysisFields()
  expect(delay).toHaveValue(15)
  await user.clear(delay)
  await user.type(delay, '8')
  await user.click(off)

  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expect(delay).toBeEnabled()
  expect(delay).toHaveValue(8)
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { automatic: false },
    },
  ])
})

it('keeps an empty delay draft when turning automatic analysis off until it is discarded', async () => {
  const { user, requests } = renderPage(
    {},
    {
      ...settings,
      analysis: { automatic: true, delayMinutes: 15 },
    },
  )
  const { off, delay, discard } = await analysisFields()
  await user.clear(delay)
  await user.click(off)
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expect(delay).toBeEnabled()
  expect(delay).toHaveValue(null)
  await user.click(discard)
  expect(delay).toHaveValue(15)
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { automatic: false },
    },
  ])
})

// The pending automatic choice stays selected and blocks a second write.
it('ignores a second click on automatic analysis while it saves', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage(
    {},
    settings,
    undefined,
    () => reply.promise,
  )
  const { on, off } = await analysisFields()
  const patches = () => requests.filter(({ method }) => method === 'PATCH')
  const expected = [
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { automatic: false },
    },
  ]
  await user.click(off)
  await waitFor(() => expect(patches()).toEqual(expected))
  expect(off).toBeChecked()
  expect(off).toHaveAttribute('aria-busy', 'true')
  expect(on).toHaveAttribute('aria-disabled', 'true')
  expect(
    screen.getByText('Wird gespeichert …', { selector: 'p' }),
  ).toBeVisible()

  await user.click(on)
  expect(off).toBeChecked()
  expect(patches()).toEqual(expected)
  reply.resolve(
    Response.json({
      ...settings,
      analysis: { automatic: false, delayMinutes: 0 },
    }),
  )
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expect(patches()).toEqual(expected)
})

it('restores automatic analysis when the server rejects the change', async () => {
  const reply = Promise.withResolvers<Response>()
  const { user } = renderPage({}, settings, undefined, () => reply.promise)
  const { on, off } = await analysisFields()
  await user.click(off)
  expect(off).toBeChecked()
  reply.resolve(
    Response.json(
      { message: 'Die Einstellungen sind gerade nicht erreichbar.' },
      { status: 409 },
    ),
  )
  expect(
    await screen.findByText(
      /^Nicht gespeichert: Die Einstellungen sind gerade nicht erreichbar\. Die automatische Analyse ist weiterhin an\.$/u,
    ),
  ).toHaveAttribute('role', 'alert')
  expect(on).toBeChecked()
})

it('sends one waiting-time save when the button is double-clicked', async () => {
  const reply = Promise.withResolvers<Response>()
  const { requests, user } = renderPage(
    {},
    settings,
    undefined,
    () => reply.promise,
  )
  const { delay, save } = await analysisFields()
  await user.clear(delay)
  await user.type(delay, '90')
  await user.dblClick(save)
  const patches = () => requests.filter(({ method }) => method === 'PATCH')
  await waitFor(() => expect(patches()).toHaveLength(1))
  expect(save).toBeDisabled()
  expect(save).toHaveAttribute('aria-busy', 'true')
  reply.resolve(
    Response.json({
      ...settings,
      analysis: { automatic: true, delayMinutes: 90 },
    }),
  )
  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 90 Minuten.',
    ),
  ).toBeVisible()
  expect(patches()).toHaveLength(1)
})

it('saves only the waiting time from a tab with stale automatic analysis', async () => {
  let server = settings
  const { user, client, requests } = renderPage(
    {},
    () => server,
    undefined,
    () =>
      Response.json({
        ...server,
        analysis: { ...server.analysis, delayMinutes: 30 },
      }),
  )
  const { on, off, delay, save } = await analysisFields()
  expect(on).toBeChecked()

  // Another tab turns off automatic analysis while this tab still shows it on.
  server = { ...server, analysis: { automatic: false, delayMinutes: 0 } }
  expect(
    client.getQueryData<AiSettings>(aiSettingsKey)?.analysis.automatic,
  ).toBe(true)
  await user.clear(delay)
  await user.type(delay, '30')
  await user.click(save)
  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 30 Minuten.',
    ),
  ).toBeVisible()

  expect(
    requests.filter(({ method }) => method === 'PATCH' || method === 'PUT'),
  ).toEqual([
    {
      path: '/api/settings/ai/analysis',
      method: 'PATCH',
      body: { delayMinutes: 30 },
    },
  ])
  expect(off).toBeChecked()
})

it('marks a new delay edit as unsaved after a successful save', async () => {
  const { user, requests } = renderPage({})
  const { delay, save } = await analysisFields()
  await user.clear(delay)
  await user.type(delay, '20')
  await user.click(save)
  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 20 Minuten.',
    ),
  ).toBeVisible()
  await user.clear(delay)
  expect(screen.getByText('Nicht gespeichert', { exact: true })).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PATCH')).toHaveLength(1)
})

it('shows monthly estimates in US dollars and names unpriced analyses', async () => {
  renderPage({}, settings, {
    currency: 'USD',
    priceListAsOf: '2026-11-28',
    months: [
      {
        month: '2026-11',
        providers: [
          {
            provider: 'anthropic',
            cost: {
              knownMicroUsd: 40_000,
              unknownRuns: 1,
              runs: 2,
              pricedRuns: 1,
            },
          },
          {
            provider: 'openai',
            cost: {
              knownMicroUsd: 54_000,
              unknownRuns: 0,
              runs: 1,
              pricedRuns: 1,
            },
          },
        ],
      },
    ],
  })

  expect(
    await screen.findByRole('heading', {
      name: 'Geschätzte Kosten der Analyse',
    }),
  ).toBeVisible()
  const table = within(await screen.findByRole('table'))
  expect(
    table.getAllByRole('columnheader').map((cell) => cell.textContent),
  ).toEqual(['Monat', 'Anthropic (Claude)', 'OpenAI (ChatGPT)'])
  const month = within(table.getByRole('row', { name: /^November 2026/u }))
  const [anthropic, openai] = month.getAllByRole('cell')
  expect(anthropic).toHaveTextContent('mindestens 0,04 $, 1 Analyse ohne Preis')
  expect(openai).toHaveTextContent('0,05 $')
  expect(screen.getByText(/Stand 28\.11\.2026\), in US-Dollar/u)).toBeVisible()
})

it('shows an empty state when no analyses have run', async () => {
  renderPage({})

  expect(await screen.findByText('Noch keine Analysen.')).toBeVisible()
  expect(screen.queryByRole('table')).not.toBeInTheDocument()
})

it('shows an error when the AI settings cannot be loaded', async () => {
  renderPage({}, 'error')

  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Einstellungen nicht erreichbar',
  )
})

it('offers the provider’s models for a stored key and the recommended ones without a key', async () => {
  const { requests, user } = renderPage({
    anthropic: {
      models: ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-erfunden-9'],
      problem: null,
    },
    openai: { models: [], problem: 'no_key' },
  })
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  await screen.findByText(
    'Die Liste zeigt die von PostFuchs geprüften Modelle von Anthropic (Claude), die dein Schlüssel nutzen darf.',
  )
  expect(
    screen.queryByRole('heading', { name: 'Über PostFuchs' }),
  ).not.toBeInTheDocument()
  expect(optionTexts(anthropic)).toEqual([
    'claude-opus-5-5: gründlich, auch bei schwierigen Briefen; mittlerer Preis (Voreinstellung)',
    'claude-sonnet-5-5: schnell und gut für die meisten Briefe; günstiger',
    'claude-haiku-5-5: sehr schnell, für einfache Briefe; sehr günstig (nicht in der aktuellen Liste von Anthropic (Claude))',
    'claude-erfunden-9',
    'Anderes Modell eintragen …',
  ])
  expect(anthropic).toHaveValue('claude-opus-5-5')

  const openAi = screen.getByLabelText('Modell für OpenAI (ChatGPT)')
  expect(optionTexts(openAi)).toEqual([
    'gpt-6.2-sol: gut für die meisten Briefe; günstig (Voreinstellung)',
    'gpt-6.2-astra: das stärkste Modell von OpenAI; teuer',
    'gpt-6-luna: sehr schnell, für einfache Briefe; sehr günstig',
    'Anderes Modell eintragen …',
  ])
  expect(
    screen.getByText(
      'Ohne Schlüssel siehst du die empfohlenen Modelle. Mit Schlüssel zeigt die Liste alle von PostFuchs geprüften Modelle von OpenAI (ChatGPT), die dein Schlüssel nutzen darf.',
    ),
  ).toBeInTheDocument()

  await user.selectOptions(anthropic, 'claude-erfunden-9')
  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist claude-erfunden-9.',
    ),
  ).toBeVisible()
  await user.selectOptions(openAi, 'Anderes Modell eintragen …')
  expect(
    screen.getByLabelText('Name des Modells für OpenAI (ChatGPT)'),
  ).toHaveAccessibleDescription(
    'Achtung: Ein Modell, das nicht in der Liste steht, hat PostFuchs nicht geprüft. Passt es nicht, scheitert die Auswertung der Briefe; den Grund zeigt dann die Seite des Briefs.',
  )
  await user.type(
    screen.getByLabelText('Name des Modells für OpenAI (ChatGPT)'),
    'gpt-6.3-erfunden',
  )
  await user.click(
    within(screen.getByRole('region', { name: 'KI-Auswertung' })).getByRole(
      'button',
      { name: 'Modell speichern' },
    ),
  )
  expect(
    await screen.findByText(
      'Gespeichert: Modell für OpenAI (ChatGPT) ist gpt-6.3-erfunden.',
    ),
  ).toBeVisible()
  expect(
    requests.filter(({ method }) => method === 'PATCH' || method === 'PUT'),
  ).toEqual([
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { models: { anthropic: 'claude-erfunden-9' } },
    },
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { models: { openai: 'gpt-6.3-erfunden' } },
    },
  ])
})

it('keeps a saved model that no list names, and asks for a name when “other” stays empty', async () => {
  const { requests, user } = renderPage(
    {
      anthropic: { models: [], problem: 'failed' },
      openai: { models: [], problem: 'no_key' },
    },
    {
      ...settings,
      providers: {
        ...settings.providers,
        anthropic: {
          ...settings.providers.anthropic,
          model: 'claude-eigenes-modell-1',
        },
      },
    },
  )
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  expect(anthropic).toHaveValue('claude-eigenes-modell-1')
  expect(
    await screen.findByText(
      'Die Modellliste von Anthropic (Claude) lässt sich gerade nicht abrufen. Du siehst die empfohlenen Modelle.',
    ),
  ).toBeInTheDocument()

  await user.selectOptions(anthropic, 'Anderes Modell eintragen …')
  expect(
    screen.getByLabelText('Name des Modells für Anthropic (Claude)'),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([])
  await user.click(
    within(screen.getByRole('region', { name: 'KI-Auswertung' })).getByRole(
      'button',
      { name: 'Modell speichern' },
    ),
  )
  expect(
    await screen.findByText(
      'Bitte trage für Anthropic (Claude) einen Modellnamen ein.',
    ),
  ).toBeInTheDocument()
  expect(
    requests.filter(({ method }) => method === 'PATCH' || method === 'PUT'),
  ).toEqual([])
})

it('stays usable while the model list does not arrive', async () => {
  const { requests, user } = renderPage({ anthropic: 'hang', openai: 'error' })
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  expect(
    screen.getByText('Die Modelle von Anthropic (Claude) werden geladen …'),
  ).toBeInTheDocument()
  expect(
    await screen.findByText(
      'Die Modellliste von OpenAI (ChatGPT) lässt sich gerade nicht abrufen. Du siehst die empfohlenen Modelle.',
    ),
  ).toBeInTheDocument()
  await user.selectOptions(anthropic, 'claude-sonnet-5-5')
  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist claude-sonnet-5-5.',
    ),
  ).toBeVisible()
  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { models: { anthropic: 'claude-sonnet-5-5' } },
    },
  ])
})

it('opens every page of a provider in a new tab', async () => {
  renderPage({
    anthropic: { models: [], problem: null },
    openai: { models: [], problem: 'no_key' },
  })
  await screen.findByLabelText('Modell für Anthropic (Claude)')
  const links = screen.getAllByRole('link', {
    name: /^(Modellübersicht|Preisliste|Schlüsselverwaltung) von /u,
  })
  expect(
    links.map((link) => [
      link.textContent,
      link.getAttribute('href'),
      link.getAttribute('target'),
      link.getAttribute('rel'),
    ]),
  ).toEqual([
    [
      'Modellübersicht von Anthropic (Claude) (öffnet in einem neuen Tab)',
      'https://platform.claude.com/docs/en/models/overview',
      '_blank',
      'noopener noreferrer',
    ],
    [
      'Preisliste von Anthropic (Claude) (öffnet in einem neuen Tab)',
      'https://platform.claude.com/docs/en/about-claude/pricing',
      '_blank',
      'noopener noreferrer',
    ],
    [
      'Modellübersicht von OpenAI (ChatGPT) (öffnet in einem neuen Tab)',
      'https://developers.openai.com/api/docs/models',
      '_blank',
      'noopener noreferrer',
    ],
    [
      'Preisliste von OpenAI (ChatGPT) (öffnet in einem neuen Tab)',
      'https://developers.openai.com/api/docs/pricing',
      '_blank',
      'noopener noreferrer',
    ],
    [
      'Schlüsselverwaltung von Anthropic (Claude) (öffnet in einem neuen Tab)',
      'https://platform.claude.com/settings/keys',
      '_blank',
      'noopener noreferrer',
    ],
    [
      'Schlüsselverwaltung von OpenAI (ChatGPT) (öffnet in einem neuen Tab)',
      'https://platform.openai.com/api-keys',
      '_blank',
      'noopener noreferrer',
    ],
  ])
})

it('shows an empty key field with the last four characters as a hint, and an empty save keeps the key', async () => {
  const { requests, user } = renderPage({
    anthropic: { models: [], problem: null },
    openai: { models: [], problem: 'no_key' },
  })
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  const field = section.getByLabelText('Neuer Schlüssel')
  await user.click(field)
  expect(field).toHaveValue('')
  expect(field).toHaveAttribute(
    'placeholder',
    'Schlüssel ist gespeichert (endet auf …WXYZ). Zum Ersetzen neuen Schlüssel eintragen.',
  )
  // Keeps browsers from filling in the saved login password.
  expect(field).toHaveAttribute('autocomplete', 'new-password')

  await user.click(section.getByRole('button', { name: 'Schlüssel ersetzen' }))
  expect(
    section.getByText(
      'Du hast keinen neuen Schlüssel eingetragen. Der gespeicherte Schlüssel bleibt unverändert.',
    ),
  ).toBeInTheDocument()
  expect(section.queryByRole('alert')).not.toBeInTheDocument()

  const openAi = within(
    screen
      .getByRole('heading', { name: 'Schlüssel für OpenAI (ChatGPT)' })
      .closest('section')!,
  )
  expect(openAi.getByLabelText('Schlüssel')).toHaveAttribute(
    'placeholder',
    'Schlüssel hier einfügen',
  )
  await user.click(openAi.getByRole('button', { name: 'Schlüssel speichern' }))
  expect(openAi.getByRole('alert')).toHaveTextContent(
    'Bitte trage einen Schlüssel ein.',
  )
  expect(
    requests.filter(({ method }) => method !== 'GET').map(({ path }) => path),
  ).toEqual([])
})

it('keeps the chosen model selectable when the provider’s list no longer names it', async () => {
  const models: Record<string, AiModelList> = {
    anthropic: {
      models: ['claude-opus-5-5', 'claude-fable-5-2'],
      problem: null,
    },
    openai: { models: [], problem: 'no_key' },
  }
  const { requests, client, user } = renderPage(models)
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  await within(anthropic).findByRole('option', { name: 'claude-fable-5-2' })
  await user.selectOptions(anthropic, 'claude-fable-5-2')

  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist claude-fable-5-2.',
    ),
  ).toBeVisible()

  // The list comes back without it (e.g. after another key was saved).
  models.anthropic = { models: [], problem: 'rejected' }
  await client.refetchQueries({ queryKey: ['ai-models'] })
  expect(
    await screen.findByText(
      'Anthropic (Claude) gibt die Modellliste für deinen Schlüssel nicht heraus (abgelehnt oder ohne Leserecht). Du siehst die empfohlenen Modelle; ob der Schlüssel taugt, zeigt „Verbindung prüfen“.',
    ),
  ).toBeInTheDocument()
  expect(anthropic).toHaveValue('claude-fable-5-2')
  expect(
    within(anthropic).getByRole('option', { selected: true }),
  ).toHaveTextContent('claude-fable-5-2')

  expect(requests.filter(({ method }) => method === 'PATCH')).toEqual([
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { models: { anthropic: 'claude-fable-5-2' } },
    },
  ])
})

it('gives “enter another model” a value that is never a model name', async () => {
  renderPage({
    anthropic: { models: [], problem: 'failed' },
    openai: { models: [], problem: 'no_key' },
  })
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  const other = within(anthropic).getByRole('option', {
    name: 'Anderes Modell eintragen …',
  }) as HTMLOptionElement
  // A saved model with this name would open the empty free-text field.
  expect(aiModelSchema.safeParse(other.value).success).toBe(false)
})

it('marks a recommended model as listed when the provider names a dated snapshot of it', async () => {
  renderPage({
    anthropic: { models: [], problem: 'failed' },
    openai: { models: ['gpt-6.2-sol-2026-10-01', 'gpt-6-luna'], problem: null },
  })
  const openAi = await screen.findByLabelText('Modell für OpenAI (ChatGPT)')
  await within(openAi).findByRole('option', { name: 'gpt-6.2-sol-2026-10-01' })
  expect(optionTexts(openAi)).toEqual([
    'gpt-6.2-sol: gut für die meisten Briefe; günstig (Voreinstellung)',
    'gpt-6.2-astra: das stärkste Modell von OpenAI; teuer (nicht in der aktuellen Liste von OpenAI (ChatGPT))',
    'gpt-6-luna: sehr schnell, für einfache Briefe; sehr günstig',
    'gpt-6.2-sol-2026-10-01',
    'Anderes Modell eintragen …',
  ])
})

it('drops the “key stays” note once the key changed meanwhile', async () => {
  let current = settings
  const { client, user } = renderPage(
    {
      anthropic: { models: [], problem: 'failed' },
      openai: { models: [], problem: 'no_key' },
    },
    () => current,
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Schlüssel ersetzen' }))
  expect(
    section.getByText(/Der gespeicherte Schlüssel bleibt unverändert/u),
  ).toBeInTheDocument()

  // Another account deletes the key.
  current = {
    ...settings,
    revision: 5,
    analysisReady: false,
    providers: {
      ...settings.providers,
      anthropic: {
        ...settings.providers.anthropic,
        keySource: null,
        keyHint: null,
        keyRevision: 5,
        keyChanged: { at: '2026-11-22T07:00:00.000Z', by: 'Anton.Test' },
      },
    },
  }
  await client.refetchQueries({ queryKey: ['ai-settings'] })
  expect(
    await section.findByText('Kein Schlüssel hinterlegt'),
  ).toBeInTheDocument()
  expect(
    section.queryByText(/Der gespeicherte Schlüssel bleibt unverändert/u),
  ).not.toBeInTheDocument()
})

it('keeps the key from the server environment on an empty save', async () => {
  const { requests, user } = renderPage(
    {
      anthropic: { models: [], problem: 'failed' },
      openai: { models: [], problem: 'no_key' },
    },
    {
      ...settings,
      providers: {
        ...settings.providers,
        anthropic: {
          ...settings.providers.anthropic,
          keySource: 'environment',
          keyHint: null,
          keyChanged: null,
        },
      },
    },
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Schlüssel speichern' }))
  expect(
    section.getByText(
      'Du hast keinen neuen Schlüssel eingetragen. PostFuchs nutzt weiter den Schlüssel aus der Server-Umgebung.',
    ),
  ).toBeInTheDocument()
  expect(section.queryByRole('alert')).not.toBeInTheDocument()
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([])
})

it('asks for a new key when the stored one can no longer be read', async () => {
  const { requests, user } = renderPage(
    {
      anthropic: { models: [], problem: 'unreadable' },
      openai: { models: [], problem: 'no_key' },
    },
    {
      ...settings,
      analysisReady: false,
      providers: {
        ...settings.providers,
        anthropic: { ...settings.providers.anthropic, keySource: 'unreadable' },
      },
    },
  )
  const section = within(
    (
      await screen.findByRole('heading', {
        name: 'Schlüssel für Anthropic (Claude)',
      })
    ).closest('section')!,
  )
  await user.click(section.getByRole('button', { name: 'Schlüssel ersetzen' }))
  expect(
    section.getByText('Bitte trage einen Schlüssel ein.'),
  ).toBeInTheDocument()
  expect(
    section.queryByText(/Der gespeicherte Schlüssel bleibt unverändert/u),
  ).not.toBeInTheDocument()
  expect(requests.filter(({ method }) => method !== 'GET')).toEqual([])
})

it('offers no old provider models once reloading the list failed', async () => {
  let fail = false
  const models: Record<string, AiModelList | 'error'> = {
    anthropic: {
      models: ['claude-opus-5-5', 'claude-fable-5-2'],
      problem: null,
    },
    openai: { models: [], problem: 'no_key' },
  }
  const { client } = renderPage(
    new Proxy(models, {
      get: (target, provider: string) =>
        fail && provider === 'anthropic' ? 'error' : target[provider],
    }),
  )
  const anthropic = await screen.findByLabelText(
    'Modell für Anthropic (Claude)',
  )
  await within(anthropic).findByRole('option', { name: 'claude-fable-5-2' })
  fail = true
  await client.refetchQueries({ queryKey: ['ai-models'] })
  expect(
    await screen.findByText(
      'Die Modellliste von Anthropic (Claude) lässt sich gerade nicht abrufen. Du siehst die empfohlenen Modelle.',
    ),
  ).toBeInTheDocument()
  expect(
    within(anthropic).queryByRole('option', { name: 'claude-fable-5-2' }),
  ).not.toBeInTheDocument()
  expect(anthropic).toHaveValue('claude-opus-5-5')
})

it('asks for the model list again a minute after a passing failure', async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true })
  try {
    const models: Record<string, AiModelList> = {
      anthropic: { models: [], problem: 'failed' },
      openai: { models: [], problem: 'no_key' },
    }
    renderPage(models)
    await screen.findByText(
      'Die Modellliste von Anthropic (Claude) lässt sich gerade nicht abrufen. Du siehst die empfohlenen Modelle.',
    )
    models.anthropic = {
      models: ['claude-opus-5-5', 'claude-fable-5-2'],
      problem: null,
    }
    await vi.advanceTimersByTimeAsync(61 * 1000)
    expect(
      await screen.findByRole('option', { name: 'claude-fable-5-2' }),
    ).toBeInTheDocument()
  } finally {
    vi.useRealTimers()
  }
})

it('offers the hold retry in settings without a link to the same page', async () => {
  renderPage(
    { anthropic: { models: ['claude-opus-5-5'], problem: null } },
    {
      ...settings,
      analysisHold: {
        reason: 'request_format',
        run: 7,
        retrying: false,
        revision: 0,
      },
      waitingDocuments: 1,
    },
  )

  expect(await screen.findByText('Analyse angehalten')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled()
  expect(
    screen.queryByRole('link', { name: 'Zu den Einstellungen' }),
  ).not.toBeInTheDocument()
})

it('explains an interrupted connection and offers to retry the held analysis', async () => {
  renderPage(
    {
      anthropic: {
        models: [settings.providers.anthropic.model],
        problem: null,
      },
    },
    {
      ...settings,
      analysisHold: {
        reason: 'receipt_unknown',
        run: 3,
        retrying: false,
        revision: 0,
      },
      waitingDocuments: 1,
    },
  )

  const notice = await screen.findByText('Die Verbindung zu Anthropic', {
    exact: false,
  })
  expect(notice).toBeVisible()
  expect(notice).toHaveTextContent('ist während einer Analyse abgebrochen.')
  expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled()
})

it('explains a transmission interrupted by a restart and offers to retry it', async () => {
  renderPage(
    { openai: { models: [settings.providers.openai.model], problem: null } },
    {
      ...settings,
      activeProvider: 'openai',
      analysisHold: {
        reason: 'request_interrupted',
        run: 4,
        retrying: false,
        revision: 0,
      },
      waitingDocuments: 1,
    },
  )

  expect(await screen.findByText('Analyse angehalten')).toBeVisible()
  expect(
    screen.getByText(
      'Ein Neustart von PostFuchs hat die Übertragung eines Briefs an OpenAI (ChatGPT) unterbrochen. Ob der Brief angekommen ist, ist unklar, deshalb wartet PostFuchs. Ein Brief wartet. Tippe auf „Erneut versuchen“, um ihn noch einmal zu senden. Dabei können für diesen Brief erneut Kosten entstehen.',
    ),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled()
})

it.each([
  { url: 'http://192.0.2.10:3000', warns: true },
  { url: 'https://postfuchs.example.org', warns: false },
  { url: 'http://localhost:3000', warns: false },
  { url: 'http://127.0.0.1:3000', warns: false },
  { url: 'http://[::1]:3000', warns: false },
])(
  'warns about sending a key over HTTP on the home network ($url)',
  async ({ url, warns }) => {
    vi.stubGlobal('location', new URL(url))
    renderPage({
      anthropic: { models: [], problem: null },
      openai: { models: [], problem: 'no_key' },
    })
    await screen.findByRole('heading', {
      name: 'Schlüssel für OpenAI (ChatGPT)',
    })
    for (const input of screen.getAllByLabelText(/^(Neuer )?Schlüssel$/u)) {
      if (warns)
        expect(input).toHaveAccessibleDescription(
          'Die Verbindung ist unverschlüsselt. Wer sie mitliest, kann deinen Schlüssel sehen. Öffne PostFuchs über HTTPS, bevor du einen Schlüssel einträgst.',
        )
      else expect(input).not.toHaveAccessibleDescription()
    }
  },
)

it('keeps the other model and delay drafts when saving, refetching and discarding', async () => {
  const { user, client, requests } = renderPage({})
  const { delay } = await analysisFields()
  const anthropic = screen.getByLabelText('Modell für Anthropic (Claude)')
  const openAi = screen.getByLabelText('Modell für OpenAI (ChatGPT)')
  await user.selectOptions(anthropic, 'Anderes Modell eintragen …')
  await user.selectOptions(openAi, 'Anderes Modell eintragen …')
  const anthropicDraft = screen.getByLabelText(
    'Name des Modells für Anthropic (Claude)',
  )
  const openAiDraft = screen.getByLabelText(
    'Name des Modells für OpenAI (ChatGPT)',
  )
  await user.type(anthropicDraft, 'claude-testmodell')
  await user.type(openAiDraft, 'gpt-angefang')
  await user.clear(delay)
  await user.type(delay, '42')

  await user.click(
    within(anthropicDraft.closest('form')!).getByRole('button', {
      name: 'Modell speichern',
    }),
  )
  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist claude-testmodell.',
    ),
  ).toBeVisible()
  expect(anthropic).toHaveValue('claude-testmodell')
  await client.refetchQueries({ queryKey: aiSettingsKey })
  // The query cache tells the page of the read in a later task.
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
  expect(openAiDraft).toHaveValue('gpt-angefang')
  expect(delay).toHaveValue(42)
  await user.click(
    within(openAiDraft.closest('form')!).getByRole('button', {
      name: 'Änderungen verwerfen',
    }),
  )
  expect(openAiDraft).not.toBeInTheDocument()
  expect(openAi).toHaveValue('gpt-6.2-sol')
  expect(delay).toHaveValue(42)
  expect(
    requests.filter(({ method }) => method === 'PATCH' || method === 'PUT'),
  ).toEqual([
    {
      path: '/api/settings/ai',
      method: 'PATCH',
      body: { models: { anthropic: 'claude-testmodell' } },
    },
  ])
})

// With the app's defaults, a write offline is refused at once instead of
// waiting and going out after reconnecting.
function useAppDefaults(client: QueryClient) {
  client.setDefaultOptions({
    ...client.getDefaultOptions(),
    mutations: createQueryClient().getDefaultOptions().mutations,
  })
}

it('restores the saved automatic switch offline without sending the change later', async () => {
  const { user, requests, client } = renderPage({})
  useAppDefaults(client)
  const { on, off } = await analysisFields()
  const writes = () => requests.filter(({ method }) => method !== 'GET')
  expect(on).toBeChecked()

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(off)

  expect(
    await screen.findByText(
      'Nicht gespeichert: Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist. Die automatische Analyse ist weiterhin an.',
    ),
  ).toBeVisible()
  expect(on).toBeChecked()
  expect(on).not.toHaveAttribute('aria-busy')
  expect(on).not.toHaveAttribute('aria-disabled')
  expect(writes()).toEqual([])
  await act(async () => onlineManager.setOnline(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(writes()).toEqual([])
  expect(on).toBeChecked()
})

it('refuses the hold retry in settings offline and never sends it later', async () => {
  const { user, requests, client } = renderPage(
    { anthropic: { models: ['claude-opus-5-5'], problem: null } },
    {
      ...settings,
      analysisHold: {
        reason: 'request_format',
        run: 7,
        retrying: false,
        revision: 0,
      },
      waitingDocuments: 1,
    },
  )
  useAppDefaults(client)
  const retry = await screen.findByRole('button', { name: 'Erneut versuchen' })

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(retry)

  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  await act(async () => onlineManager.setOnline(true))
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(
    requests.filter(({ path }) => path === '/api/settings/ai/hold/retry'),
  ).toEqual([])
})

// A provider or model change disables retry until its answer arrives.
it.each(['provider', 'model'] as const)(
  'locks the hold retry while a %s change saves',
  async (field) => {
    const server = createAiSettingsServer(
      {
        ...settings,
        analysisHold: {
          reason: 'request_format',
          run: 7,
          retrying: false,
          revision: 0,
        },
        waitingDocuments: 1,
        providers: {
          ...settings.providers,
          openai: {
            ...settings.providers.openai,
            keySource: 'settings',
            keyHint: 'QRST',
          },
        },
      },
      {
        models: { anthropic: { models: ['brief-test-v2'], problem: null } },
      },
    )
    vi.stubGlobal('fetch', server.fetch)
    const { user } = mountPage()
    const retry = await screen.findByRole('button', {
      name: 'Erneut versuchen',
    })
    const change = server.hold({ method: 'PATCH', path: '/api/settings/ai' })
    const requests = () =>
      server.requests.filter(({ method }) => method !== 'GET')
    const patch = {
      method: 'PATCH',
      path: '/api/settings/ai',
      body:
        field === 'provider'
          ? { activeProvider: 'openai' }
          : { models: { anthropic: 'brief-test-v2' } },
    }
    if (field === 'provider') {
      await user.click(screen.getByRole('radio', { name: 'OpenAI (ChatGPT)' }))
    } else {
      const model = screen.getByLabelText('Modell für Anthropic (Claude)')
      await within(model).findByRole('option', { name: 'brief-test-v2' })
      await user.selectOptions(model, 'brief-test-v2')
    }
    await change.arrived
    expect(retry).toBeDisabled()
    await user.click(retry)
    expect(requests()).toEqual([patch])

    // The change answer names another hold: the retry must send its run,
    // not the one shown before the change.
    server.setHold({
      reason: 'request_format',
      run: 8,
      retrying: false,
      revision: 0,
    })
    change.respond()
    await waitFor(() => expect(retry).toBeEnabled())
    expect(requests()).toEqual([patch])
    await user.click(retry)
    expect(
      await screen.findByText(
        'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
      ),
    ).toBeVisible()
    expect(requests()).toEqual([
      patch,
      {
        method: 'POST',
        path: '/api/settings/ai/hold/retry',
        body: { run: 8, revision: 0 },
      },
    ])
  },
)

// An offline retry fails immediately and stays unsent when the connection returns.
it('refuses the hold retry offline at once', async () => {
  const server = createAiSettingsServer({
    ...settings,
    analysisHold: {
      reason: 'request_format',
      run: 7,
      retrying: false,
      revision: 0,
    },
    waitingDocuments: 1,
  })
  vi.stubGlobal('fetch', server.fetch)
  const { user, client } = mountPage()
  useAppDefaults(client)
  const retry = await screen.findByRole('button', { name: 'Erneut versuchen' })
  const writes = () => server.requests.filter(({ method }) => method !== 'GET')

  onTestFinished(() => onlineManager.setOnline(true))
  act(() => onlineManager.setOnline(false))
  await user.click(retry)
  expect(
    await screen.findByText(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    ),
  ).toBeVisible()
  expect(retry).toBeEnabled()
  expect(retry).not.toHaveAttribute('aria-busy')
  expect(writes()).toEqual([])

  await act(async () => onlineManager.setOnline(true))
  await client.resumePausedMutations()
  expect(writes()).toEqual([])
})

it.each([
  [
    'a server error',
    () => Response.json({ message: 'Fehler' }, { status: 500 }),
  ],
  ['a network failure', () => Promise.reject(new TypeError('Failed to fetch'))],
] as const)(
  'shows the household language failing on %s in its section only, and the key stays usable',
  async (_case, answer) => {
    household = answer
    const { requests, user } = renderPage(
      {},
      undefined,
      undefined,
      undefined,
      async () =>
        Response.json({ result: 'ok', message: 'Verbindung geprüft.' }),
    )
    const section = within(
      await screen.findByRole('region', { name: 'Sprache' }),
    )
    expect(
      await section.findByText(
        'Die Sprache für Zusammenfassungen und Kalender ließ sich nicht laden. Lade die Seite neu, um es noch einmal zu versuchen.',
      ),
    ).toBeVisible()
    // No other error: the AI part reads as usual.
    expect(
      screen.getAllByRole('alert').map(({ textContent }) => textContent),
    ).toEqual([
      'Zur Auswertung gehen Briefe als PDF an Anthropic (Claude). Briefe aus dem Ordner „privat“ gehen nie an einen Anbieter. Ein Wechsel gilt für alle Briefe, die noch nicht ausgewertet sind, auch für fehlgeschlagene; schon ausgewertete Briefe werden nicht neu ausgewertet.',
      'Die Sprache für Zusammenfassungen und Kalender ließ sich nicht laden. Lade die Seite neu, um es noch einmal zu versuchen.',
    ])

    const keySection = screen
      .getByRole('heading', { name: /^Schlüssel für Anthropic/u })
      .closest('section')!
    await user.click(
      within(keySection).getByRole('button', { name: 'Verbindung prüfen' }),
    )
    expect(await screen.findByText('Verbindung geprüft.')).toBeVisible()
    await user.click((await analysisFields()).off)
    await waitFor(() =>
      expect(requests).toContainEqual({
        path: '/api/settings/ai/analysis',
        method: 'PATCH',
        body: { automatic: false },
      }),
    )
  },
)
