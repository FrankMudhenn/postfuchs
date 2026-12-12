import '@testing-library/jest-dom/vitest'
import type { AiKeyCheck, AiSettings } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from '@tanstack/react-query'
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
import { MemoryRouter } from 'react-router'
import { afterEach, expect, it, vi } from 'vitest'
import { AnalysisBanner } from '@/components/analysis-banner'
import { SaveNoticeProvider } from '@/components/save-notice'
import { createAiSettingsServer } from '@/test-support/ai-settings-server'
import { SettingsPage } from './settings'

// A write answer while unclear promises nothing about what holds now (#297).
const unconfirmed =
  'Gespeichert. Ob inzwischen noch etwas geändert wurde, ist unklar. PostFuchs liest den Stand gerade neu.'

const initial: AiSettings = {
  revision: 12,
  served: { boot: 'b1', seq: 1 },
  activeProvider: 'anthropic',
  analysis: { automatic: true, delayMinutes: 15 },
  analysisReady: true,
  waitingDocuments: 2,
  analysisHold: { reason: 'billing', run: 42, retrying: false, revision: 0 },
  keyProblem: null,
  changed: { at: '2026-11-22T12:00:00.000Z', by: 'Zora.Test' },
  providers: {
    anthropic: {
      model: 'brief-test-v1',
      defaultModel: 'brief-test-v1',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'abcd',
      keyRevision: 7,
      keyChanged: null,
    },
    openai: {
      model: 'post-test-v1',
      defaultModel: 'post-test-v1',
      keySource: 'settings',
      environmentFallback: false,
      keyHint: 'qrst',
      keyRevision: 9,
      keyChanged: null,
    },
  },
}

const settingsPath = '/api/settings/ai'
const analysisPath = '/api/settings/ai/analysis'
const anthropicKeyPath = '/api/settings/ai/keys/anthropic'
const automaticOff = {
  method: 'PATCH',
  path: '/api/settings/ai/analysis',
  body: { automatic: false },
}
const switchProvider = {
  method: 'PATCH',
  path: '/api/settings/ai',
  body: { activeProvider: 'openai' },
}
const readRequest = { method: 'GET', path: '/api/settings/ai', body: undefined }
const savingText =
  'Deine Änderung wird gespeichert. Wohin Briefe gehen, steht hier, sobald PostFuchs antwortet.'
const checkingText =
  'Unklar, ob deine Änderung gespeichert wurde. PostFuchs prüft den Stand …'
const unknownText =
  'PostFuchs konnte die Einstellungen gerade nicht lesen. Ob und wohin Briefe von selbst gehen, ist deshalb unklar.'
const pendingHold =
  'Ob die Analyse angehalten ist, steht hier wieder, sobald PostFuchs antwortet.'
const unknownHold = 'Ob die Analyse angehalten ist, ist gerade unklar.'
const automaticOnText =
  'Ein normal eingegangener Brief geht nach Ablauf der Wartezeit an die KI. Was dort angekommen ist, lässt sich nicht zurückholen. In der Wartezeit kannst du ihn am Brief noch als privat markieren.'
const automaticOffText =
  'Kein Brief geht von selbst an die KI. Die Texterkennung läuft trotzdem, der Brief ist abgelegt und durchsuchbar, nur ohne Zusammenfassung, Zahlung und Aufgaben. Du startest die Analyse am Brief oder für mehrere wartende Briefe in der Ablage. Nach einem Fehler startest du die Analyse am Brief mit „Erneut versuchen“.'

afterEach(() => {
  cleanup()
  onlineManager.setOnline(true)
  vi.unstubAllGlobals()
})

function setup(
  settings = initial,
  path = '/einstellungen/ki',
  check?: Partial<Record<'anthropic' | 'openai', AiKeyCheck>>,
) {
  const server = createAiSettingsServer(settings, {
    check,
    models: {
      anthropic: { models: ['brief-test-v1', 'brief-test-v2'], problem: null },
      openai: { models: ['post-test-v1', 'post-test-v2'], problem: null },
    },
  })
  vi.stubGlobal('fetch', server.fetch)
  // Only the reads a test starts, or the page itself, go out: no extra
  // read on focus or reconnect could stand in for the one under test.
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
    },
  })
  function mount(page = <SettingsPage />) {
    return render(
      <QueryClientProvider client={client}>
        <MemoryRouter initialEntries={[path]}>
          <SaveNoticeProvider>{page}</SaveNoticeProvider>
        </MemoryRouter>
      </QueryClientProvider>,
    )
  }
  const read = () =>
    client.refetchQueries({ queryKey: ['ai-settings'], exact: true })
  async function failBackgroundRead() {
    const held = server.hold({ method: 'GET', path: settingsPath })
    const refresh = read()
    await held.arrived
    held.fail('network')
    await refresh
  }
  const writes = () => server.requests.filter(({ method }) => method !== 'GET')
  const reads = () =>
    server.requests.filter(
      ({ method, path }) => method === 'GET' && path === '/api/settings/ai',
    )
  return {
    client,
    mount,
    server,
    read,
    failBackgroundRead,
    writes,
    reads,
    user: userEvent.setup(),
  }
}

/**
 * The query cache tells the page of a change in a later task. A check that
 * something stayed as it was waits for that task first, or it would only
 * see the page from before the change.
 */
async function settle() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)))
}

function evaluation() {
  return within(screen.getByRole('region', { name: 'KI-Auswertung' }))
}

function policy() {
  return within(
    screen.getByRole('region', { name: 'Wann Briefe an die KI gehen' }),
  )
}

function automatic(name: 'An' | 'Aus') {
  return within(
    policy().getByRole('radiogroup', {
      name: 'Briefe automatisch analysieren',
    }),
  ).getByRole('radio', { name })
}

function provider(name: 'Anthropic (Claude)' | 'OpenAI (ChatGPT)') {
  return within(
    evaluation().getByRole('radiogroup', {
      name: 'Welcher Anbieter wertet die Briefe aus?',
    }),
  ).getByRole('radio', { name })
}

function fields() {
  return {
    anthropic: provider('Anthropic (Claude)'),
    openai: provider('OpenAI (ChatGPT)'),
    anthropicModel: screen.getByLabelText('Modell für Anthropic (Claude)'),
    openaiModel: screen.getByLabelText('Modell für OpenAI (ChatGPT)'),
    delay: policy().getByRole('spinbutton', {
      name: 'Wartezeit vor der Analyse (Minuten)',
    }),
    saveDelay: policy().getByRole('button', { name: 'Speichern' }),
    retry: evaluation().getByRole('button', { name: 'Erneut versuchen' }),
  }
}

function keys(name: 'Anthropic (Claude)' | 'OpenAI (ChatGPT)') {
  return within(
    screen
      .getByRole('heading', { name: `Schlüssel für ${name}` })
      .closest('section')!,
  )
}

async function waitForSettings() {
  await screen.findByRole('region', { name: 'KI-Auswertung' })
}

function expectSelection({
  on = true,
  anthropic = true,
  anthropicModel = 'brief-test-v1',
  openaiModel = 'post-test-v1',
  delay = 15,
} = {}) {
  const view = fields()
  for (const [radio, selected] of [
    [automatic('An'), on],
    [automatic('Aus'), !on],
    [view.anthropic, anthropic],
    [view.openai, !anthropic],
  ] as const) {
    if (selected) expect(radio).toBeChecked()
    else expect(radio).not.toBeChecked()
  }
  expect(view.anthropicModel).toHaveValue(anthropicModel)
  expect(view.openaiModel).toHaveValue(openaiModel)
  expect(view.delay).toHaveValue(delay)
}

function expectConfirmed({
  on = true,
  anthropic = true,
  anthropicModel = 'brief-test-v1',
  openaiModel = 'post-test-v1',
  delay = 15,
  anthropicKey = 'Schlüssel hinterlegt (endet auf …abcd)',
  openaiKey = 'Schlüssel hinterlegt (endet auf …qrst)',
  hold = 'Bei Anthropic (Claude) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. 2 Briefe warten.',
  retrying = false,
} = {}) {
  const destination = anthropic
    ? 'Zur Auswertung gehen Briefe als PDF an Anthropic (Claude).'
    : 'Zur Auswertung gehen Briefe als PDF an OpenAI (ChatGPT).'
  expect(
    evaluation().getByText(
      (_, node) =>
        node?.tagName === 'P' && node.textContent!.includes(destination),
    ),
  ).toBeVisible()
  expect(evaluation().queryByText('Stand unklar')).not.toBeInTheDocument()
  expect(
    policy().getByText(on ? automaticOnText : automaticOffText),
  ).toBeVisible()
  expectSelection({ on, anthropic, anthropicModel, openaiModel, delay })
  expect(keys('Anthropic (Claude)').getByText(anthropicKey)).toBeVisible()
  expect(keys('OpenAI (ChatGPT)').getByText(openaiKey)).toBeVisible()
  expect(evaluation().getByText('Analyse angehalten')).toBeVisible()
  expect(evaluation().getByText(hold, { exact: false })).toBeVisible()
  if (retrying) expect(fields().retry).toBeDisabled()
  else expect(fields().retry).toBeEnabled()
}

function expectPending(state: 'saving' | 'checking') {
  const checking = state === 'checking'
  expect(
    evaluation().getByText(checking ? checkingText : savingText, {
      exact: false,
    }),
  ).toBeVisible()
  expect(
    evaluation().queryByText(/Zur Auswertung gehen Briefe als PDF an/u),
  ).not.toBeInTheDocument()
  expect(
    policy().getByText(
      checking ? 'Stand wird geprüft …' : 'Wird gespeichert …',
      { selector: 'p' },
    ),
  ).toBeVisible()
  expect(
    keys('Anthropic (Claude)').getByText(
      checking
        ? 'Stand wird geprüft …'
        : 'Schlüssel hinterlegt (endet auf …abcd)',
    ),
  ).toBeVisible()
  expect(
    keys('OpenAI (ChatGPT)').getByText(
      checking
        ? 'Stand wird geprüft …'
        : 'Schlüssel hinterlegt (endet auf …qrst)',
    ),
  ).toBeVisible()
  expect(evaluation().getByText(pendingHold)).toBeVisible()
  expect(
    evaluation().queryByText(/Guthaben aufgebraucht/u),
  ).not.toBeInTheDocument()
  expect(
    evaluation().queryByText(/noch kein Schlüssel hinterlegt/u),
  ).not.toBeInTheDocument()
  expect(fields().retry).toBeDisabled()
  expect(
    evaluation().getByText(
      /^Zuletzt gespeichert: .* von Zora\.Test \(Anbieter, Modelle, Automatik oder Wartezeit\)$/u,
    ),
  ).toBeVisible()
}

function expectUnclear() {
  expect(evaluation().getByText('Stand unklar')).toBeVisible()
  expect(evaluation().getByText(unknownText)).toBeVisible()
  expect(
    evaluation().queryByText(/Zur Auswertung gehen Briefe als PDF an/u),
  ).not.toBeInTheDocument()
  expect(evaluation().getByRole('button', { name: 'Neu laden' })).toBeEnabled()
  expect(
    policy().getByText(
      'Ob Briefe von selbst an die KI gehen, ist gerade unklar.',
    ),
  ).toBeVisible()
  const view = fields()
  for (const radio of [
    automatic('An'),
    automatic('Aus'),
    view.anthropic,
    view.openai,
  ]) {
    expect(radio).not.toBeChecked()
    expect(radio).not.toHaveAttribute('aria-disabled', 'true')
  }
  for (const model of [view.anthropicModel, view.openaiModel]) {
    expect(model).toHaveDisplayValue('– Stand unklar –')
  }
  expect(
    evaluation().getByText('zuletzt bestätigt: brief-test-v1'),
  ).toBeVisible()
  expect(
    evaluation().getByText('zuletzt bestätigt: post-test-v1'),
  ).toBeVisible()
  expect(
    evaluation().getByText(/^zuletzt bestätigt: Anthropic \(Claude\) \(/u),
  ).toBeVisible()
  expect(policy().getByText(/^zuletzt bestätigt: An \(/u)).toBeVisible()
  expect(
    policy().getByText('Angezeigt ist der zuletzt bestätigte Wert.'),
  ).toBeVisible()
  expect(view.delay).toHaveValue(15)
  expect(view.saveDelay).toBeEnabled()
  expect(
    screen.getAllByText('Ob ein Schlüssel hinterlegt ist, ist gerade unklar.'),
  ).toHaveLength(2)
  expect(evaluation().getByText(unknownHold)).toBeVisible()
  expect(
    evaluation().queryByText(/Guthaben aufgebraucht/u),
  ).not.toBeInTheDocument()
  expect(
    evaluation().queryByText(/noch kein Schlüssel hinterlegt/u),
  ).not.toBeInTheDocument()
  expect(view.retry).toBeDisabled()
  expect(
    evaluation().getByText(
      /^Zuletzt gespeichert: .* von Zora\.Test .*zuletzt bestätigt$/u,
    ),
  ).toBeVisible()
}

it.each([true, false])(
  'shows the confirmed answer with automatic analysis set to %s',
  async (on) => {
    const { mount, reads } = setup({
      ...initial,
      analysis: { automatic: on, delayMinutes: 15 },
    })
    mount()
    await waitForSettings()
    expectConfirmed({ on })
    expect(
      evaluation().getByText(
        /^Zuletzt gespeichert: .* von Zora\.Test \(Anbieter, Modelle, Automatik oder Wartezeit\)$/u,
      ),
    ).toBeVisible()
    expect(reads()).toEqual([readRequest])
  },
)

it('shows loading and then the first read error without offering a settings form', async () => {
  const { mount, server, reads } = setup()
  const first = server.hold({ method: 'GET', path: settingsPath })
  mount()
  await first.arrived
  expect(screen.getByText('Einstellungen werden geladen …')).toBeVisible()
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  first.fail(500)
  expect(await screen.findByText('Interner Fehler')).toBeVisible()
  expect(screen.queryByRole('radiogroup')).not.toBeInTheDocument()
  expect(reads()).toEqual([readRequest])
})

// Also when the very first read failed, "Neu laden" reads again (#297).
it('offers to read again after the first read failed', async () => {
  const { mount, server, user, reads } = setup()
  const first = server.hold({ method: 'GET', path: settingsPath })
  mount()
  await first.arrived
  first.fail(500)
  expect(await screen.findByText('Interner Fehler')).toBeVisible()
  const again = server.hold({ method: 'GET', path: settingsPath })
  await user.click(screen.getByRole('button', { name: 'Neu laden' }))
  await again.arrived
  // While it reads, the page loads anew: no second click is offered.
  expect(
    await screen.findByText('Einstellungen werden geladen …'),
  ).toBeVisible()
  expect(
    screen.queryByRole('button', { name: 'Neu laden' }),
  ).not.toBeInTheDocument()
  expect(reads()).toEqual([readRequest, readRequest])
  again.respond()
  await waitForSettings()
  expectConfirmed()
})

it('shows the pending automatic choice and builds the saved notice from the answer for that write', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(automatic('Aus'))
  await write.arrived
  expect(writes()).toEqual([automaticOff])
  expectPending('saving')
  expectSelection({ on: false })
  expect(automatic('Aus')).toHaveAttribute('aria-busy', 'true')

  write.process()
  server.change((draft) => {
    draft.analysis.automatic = true
  })
  write.respond('current-settings')

  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
  expectConfirmed()
  expect(writes()).toEqual([automaticOff])
})

it('hides the active provider’s missing-key warning during saving, checking and uncertainty', async () => {
  const { mount, server, reads, user, writes } = setup({
    ...initial,
    analysisReady: false,
    analysisHold: null,
    providers: {
      ...initial.providers,
      anthropic: {
        ...initial.providers.anthropic,
        keySource: null,
        keyHint: null,
      },
    },
  })
  mount()
  await waitForSettings()
  expect(
    keys('Anthropic (Claude)').getByRole('button', {
      name: 'Verbindung prüfen',
    }),
  ).toBeDisabled()
  const warning = 'Für Anthropic (Claude) ist noch kein Schlüssel hinterlegt.'
  expect(evaluation().getByText(warning, { exact: false })).toBeVisible()
  expect(
    keys('Anthropic (Claude)').getByText('Kein Schlüssel hinterlegt'),
  ).toBeVisible()

  const write = server.hold({ method: 'PATCH', path: analysisPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(automatic('Aus'))
  await write.arrived
  expect(writes()).toEqual([automaticOff])
  expect(evaluation().getByText(savingText, { exact: false })).toBeVisible()
  expect(
    evaluation().queryByText(warning, { exact: false }),
  ).not.toBeInTheDocument()

  write.fail(500)
  await check.arrived
  expect(
    await evaluation().findByText(checkingText, { exact: false }),
  ).toBeVisible()
  expect(
    evaluation().queryByText(warning, { exact: false }),
  ).not.toBeInTheDocument()

  check.fail('network')
  expect(await evaluation().findByText('Stand unklar')).toBeVisible()
  expect(
    evaluation().queryByText(warning, { exact: false }),
  ).not.toBeInTheDocument()
  expect(reads()).toEqual([readRequest, readRequest])
})

it.each([
  { failure: 'network-after-processing', on: false },
  { failure: 500, on: true },
] as const)(
  'checks the server after $failure and confirms its answer',
  async ({ failure, on }) => {
    const { mount, server, user, reads, writes } = setup()
    mount()
    await waitForSettings()
    const write = server.hold({ method: 'PATCH', path: analysisPath })
    const check = server.hold({ method: 'GET', path: settingsPath })
    await user.click(automatic('Aus'))
    await write.arrived
    expect(writes()).toEqual([automaticOff])

    write.fail(failure)
    await check.arrived
    await evaluation().findByText(checkingText, { exact: false })
    expectPending('checking')
    // Nothing is chosen, also not the value just sent: whether it holds is
    // what the check tells (#297).
    expect(automatic('Aus')).not.toBeChecked()
    expect(automatic('An')).not.toBeChecked()
    expect(fields().anthropic).not.toBeChecked()
    expect(fields().openai).not.toBeChecked()
    expect(fields().anthropicModel).toHaveDisplayValue('– Stand unklar –')
    expect(automatic('Aus')).toHaveAttribute('aria-busy', 'true')
    await user.click(fields().retry)
    expect(writes()).toEqual([automaticOff])
    expect(reads()).toEqual([readRequest, readRequest])

    check.respond()
    expect(
      await screen.findByText(
        'Unklar, ob das gespeichert wurde. Angezeigt ist jetzt der Stand von PostFuchs.',
      ),
    ).toBeVisible()
    expectConfirmed({ on })
    expect(writes()).toEqual([automaticOff])
  },
)

it('loses its confirmed values when the check fails and recovers with a fresh GET', async () => {
  const { mount, server, user, reads, writes } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(automatic('Aus'))
  await write.arrived
  expect(writes()).toEqual([automaticOff])
  write.fail('network-after-processing')
  await check.arrived
  check.fail('network')
  await evaluation().findByText('Stand unklar')
  expectUnclear()
  expect(reads()).toEqual([readRequest, readRequest])

  await user.click(fields().retry)
  expect(writes()).toEqual([automaticOff])
  await user.click(evaluation().getByRole('button', { name: 'Neu laden' }))
  await waitFor(() => expectConfirmed({ on: false }))
  expect(reads()).toEqual([readRequest, readRequest, readRequest])
  expect(writes()).toEqual([automaticOff])
})

it('confirms the saved timing and refuses a list changed in another tab', async () => {
  const { mount, user, writes, server } = setup({
    ...initial,
    analysisHold: null,
    analysis: { automatic: false, delayMinutes: 15 },
    automaticRelease: {
      dueNow: 1,
      dueLater: 1,
      stamp: 'a'.repeat(64),
    },
  })
  mount()
  await waitForSettings()
  expect(
    policy().getByText('2 Briefe warten auf die automatische Analyse.'),
  ).toBeVisible()
  await user.click(automatic('An'))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Automatische Analyse einschalten?' }),
  )
  expect(dialog.getByText('1 Brief ist sofort fällig.')).toBeVisible()
  expect(dialog.getByText('1 Brief ist später fällig.')).toBeVisible()
  expect(
    dialog.getByText(
      'Zu „später“ zählen auch Briefe, deren Texterkennung noch nicht abgeschlossen ist.',
    ),
  ).toBeVisible()
  expect(dialog.getByText(/15 Minuten zählen ab dem Eingang/u)).toBeVisible()
  await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
  expect(automatic('Aus')).toBeChecked()
  expect(writes()).toEqual([])

  await user.click(automatic('An'))
  server.setState({
    automaticRelease: { dueNow: 1, dueLater: 0, stamp: 'b'.repeat(64) },
  })
  await user.click(screen.getByRole('button', { name: 'Einschalten' }))
  expect(
    await screen.findByText(
      /Die wartenden Briefe oder die Einstellungen haben sich geändert/u,
    ),
  ).toBeVisible()
  expect(automatic('Aus')).toBeChecked()
  expect(
    policy().getByText('1 Brief wartet auf die automatische Analyse.'),
  ).toBeVisible()
  await user.click(automatic('An'))
  await user.click(screen.getByRole('button', { name: 'Einschalten' }))
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: {
        automatic: true,
        ifWaiting:
          'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
      },
    },
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: {
        automatic: true,
        ifWaiting:
          'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb',
      },
    },
  ])
})

it('prepares a delay without enabling automatic analysis and refuses a stale change', async () => {
  const { mount, user, writes, server } = setup({
    ...initial,
    analysisHold: null,
    waitingDocuments: 0,
    analysis: { automatic: false, delayMinutes: 0 },
  })
  mount()
  await waitForSettings()
  expect(
    policy().getByText('Kein Brief wartet auf die automatische Analyse.'),
  ).toBeVisible()
  const delay = policy().getByRole('spinbutton')
  const saveDelay = policy().getByRole('button', { name: 'Speichern' })
  await user.clear(delay)
  await user.type(delay, '30')
  await user.click(automatic('An'))
  expect(
    await screen.findByText(
      'Speichere oder verwirf zuerst die geänderte Wartezeit.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([])
  await user.click(saveDelay)
  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 30 Minuten.',
    ),
  ).toBeVisible()
  expect(automatic('Aus')).toBeChecked()
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { delayMinutes: 30, ifAutomatic: false },
    },
  ])
  await user.clear(delay)
  await user.type(delay, '10')
  server.setState({ analysis: { automatic: true, delayMinutes: 30 } })
  await user.click(saveDelay)
  expect(
    await screen.findByText(
      /Die wartenden Briefe oder die Einstellungen haben sich geändert/u,
    ),
  ).toBeVisible()
  expect(automatic('An')).toBeChecked()
  expect(delay).toHaveValue(10)
  expect(saveDelay).toBeDisabled()
  await user.clear(delay)
  await user.type(delay, '20')
  expect(saveDelay).toBeEnabled()
})

it('withdraws an open confirmation when a refresh changes its letters', async () => {
  const { mount, user, writes, server, read } = setup({
    ...initial,
    analysis: { automatic: false, delayMinutes: 0 },
    automaticRelease: { dueNow: 1, dueLater: 0, stamp: 'a'.repeat(64) },
  })
  mount()
  await waitForSettings()
  await user.click(automatic('An'))
  const confirm = screen.getByRole('button', { name: 'Einschalten' })
  expect(confirm).toBeEnabled()
  server.setState({
    automaticRelease: { dueNow: 1, dueLater: 0, stamp: 'b'.repeat(64) },
  })
  await act(read)
  await waitFor(() => expect(confirm).toBeDisabled())
  await user.click(confirm)
  expect(writes()).toEqual([])
})

it('keeps the waiting time editable before and during the click on "An"', async () => {
  const { mount, server, user } = setup({
    ...initial,
    analysis: { automatic: false, delayMinutes: 15 },
  })
  mount()
  await waitForSettings()
  expect(fields().delay).toBeEnabled()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(automatic('An'))
  await write.arrived
  expect(automatic('An')).toHaveAttribute('aria-busy', 'true')
  expect(fields().delay).toBeEnabled()
  write.respond()
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist an.'),
  ).toBeVisible()
  expect(fields().delay).toBeEnabled()
})

it('drops the retry note once a new hold is shown', async () => {
  const { mount, server, read, user } = setup()
  mount()
  await waitForSettings()
  await user.click(fields().retry)
  const note =
    'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.'
  expect(await evaluation().findByText(note)).toBeVisible()

  server.setHold({
    reason: 'request_format',
    run: 43,
    retrying: false,
    revision: 0,
  })
  await act(read)
  await evaluation().findByText(
    'Anthropic (Claude) lehnt die Anfragen von PostFuchs ab, weil ihr Aufbau nicht zu seinen Regeln passt.',
    { exact: false },
  )
  await settle()
  expect(evaluation().queryByText(note)).not.toBeInTheDocument()
})

it('hides a successful key check while the state is unclear', async () => {
  const success = 'Verbindung klappt. Der Schlüssel gilt.'
  const { mount, user, failBackgroundRead } = setup(
    initial,
    '/einstellungen/ki',
    { anthropic: { result: 'ok', message: success } },
  )
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(await anthropic.findByText(success)).toBeVisible()

  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  await settle()
  expect(anthropic.queryByText(success)).not.toBeInTheDocument()
})

it('saves the unchanged waiting time while the state is unclear', async () => {
  const { mount, user, failBackgroundRead, writes } = setup()
  mount()
  await waitForSettings()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  expect(fields().delay).toHaveValue(15)

  await user.click(fields().saveDelay)
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { delayMinutes: 15 },
    },
  ])
  await waitFor(() => expectConfirmed())
})

// A write of one control does not make the others known again: the last
// confirmed "An" must not show as chosen, or a click on it would send nothing.
it('keeps the other controls unclear while one control saves after a failed read', async () => {
  const { mount, server, user, failBackgroundRead, writes } = setup()
  mount()
  await waitForSettings()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  // Another tab turned it off; this page last saw "An".
  server.change((draft) => {
    draft.analysis.automatic = false
  })
  const change = server.hold({ method: 'PATCH', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await change.arrived
  await settle()
  expect(automatic('An')).not.toBeChecked()
  expect(automatic('Aus')).not.toBeChecked()
  expect(evaluation().getByText('Stand unklar')).toBeVisible()

  await user.click(automatic('An'))
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  expect(writes()).toEqual([
    switchProvider,
    { method: 'PATCH', path: analysisPath, body: { automatic: true } },
  ])
  change.respond()
  await waitFor(() =>
    expect(provider('OpenAI (ChatGPT)')).not.toHaveAttribute(
      'aria-disabled',
      'true',
    ),
  )
  await settle()
  expect(automatic('An')).toBeChecked()
  expect(provider('OpenAI (ChatGPT)')).toBeChecked()
})

it('shows an unsuccessful background read immediately and accepts a newer write of the last confirmed choice', async () => {
  const { mount, server, user, failBackgroundRead, reads, writes } = setup()
  mount()
  await waitForSettings()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  expectUnclear()

  // Another tab turned it off, so the last confirmed “An” must write again.
  server.change((draft) => {
    draft.analysis.automatic = false
  })
  await user.click(automatic('An'))
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  // Only the read after the write ends "unklar" (#297).
  await waitFor(() => expectConfirmed())
  expect(reads()).toEqual([readRequest, readRequest, readRequest])
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { automatic: true },
    },
  ])
})

it('lets the last confirmed provider be selected again while the read state is unclear', async () => {
  const { mount, server, failBackgroundRead, user, writes } = setup()
  mount()
  await waitForSettings()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  server.change((draft) => {
    draft.activeProvider = 'openai'
  })
  await user.click(provider('Anthropic (Claude)'))
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  await waitFor(() => expectConfirmed())
  expect(writes()).toEqual([
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { activeProvider: 'anthropic' },
    },
  ])
})

// The clicked option stays chosen and locked until its answer; a second
// click right after it sends nothing. (That it shows without delay in a real
// browser is checked by the Playwright test with `check()`.)
it.each([
  {
    name: 'automatic analysis',
    first: () => automatic('Aus'),
    second: () => automatic('An'),
    write: {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { automatic: false },
    },
  },
  {
    name: 'provider',
    first: () => provider('OpenAI (ChatGPT)'),
    second: () => provider('Anthropic (Claude)'),
    write: {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { activeProvider: 'openai' },
    },
  },
])(
  'keeps the clicked $name option locked until its answer',
  async ({ first, second, write }) => {
    const { mount, server, writes } = setup()
    mount()
    await waitForSettings()
    const held = server.hold({ method: 'PATCH' })
    fireEvent.click(first())
    expect(first()).toBeChecked()
    expect(second()).not.toBeChecked()
    expect(second()).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(second())
    expect(first()).toBeChecked()

    await held.arrived
    expect(writes()).toEqual([write])
    held.respond()
    await waitFor(() =>
      expect(second()).not.toHaveAttribute('aria-disabled', 'true'),
    )
    expect(first()).toBeChecked()
    expect(writes()).toEqual([write])
  },
)

it('gives a higher revision precedence when two writes arrive in reverse order', async () => {
  const { mount, server, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const first = server.hold({ method: 'PATCH', path: settingsPath })
  const second = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await first.arrived
  first.process()
  expect(provider('OpenAI (ChatGPT)')).toBeChecked()
  expect(provider('Anthropic (Claude)')).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(automatic('Aus')).not.toHaveAttribute('aria-disabled', 'true')
  await user.click(automatic('Aus'))
  await second.arrived
  expect(writes()).toEqual([switchProvider, automaticOff])

  second.respond()
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expect(evaluation().getByText(savingText, { exact: false })).toBeVisible()

  first.respond()
  expect(
    await screen.findByText(
      'Gespeichert. Inzwischen wurde noch einmal geändert. Angezeigt ist der neueste Stand.',
    ),
  ).toBeVisible()
  await settle()
  expectConfirmed({
    on: false,
    anthropic: false,
    hold: 'Bei OpenAI (ChatGPT) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. 2 Briefe warten.',
  })
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([switchProvider, automaticOff])
})

// A read that left after the write was processed has the same revision and
// may arrive first; nothing changed in between, so the note is the usual one.
it('names the saved value when a later read with the same revision arrives before the write answer', async () => {
  const { mount, server, read, user, writes } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(automatic('Aus'))
  await write.arrived
  write.process()
  await act(read)

  write.respond()
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expect(
    screen.queryByText(
      'Gespeichert. Inzwischen wurde noch einmal geändert. Angezeigt ist der neueste Stand.',
    ),
  ).not.toBeInTheDocument()
  await waitFor(() => expectConfirmed({ on: false }))
  expect(writes()).toEqual([automaticOff])
})

it('keeps a write after an earlier GET arrives and accepts a later read from a second tab or restored backup', async () => {
  const { mount, server, read, user, reads, writes } = setup()
  mount()
  await waitForSettings()
  const earlier = server.hold({ method: 'GET', path: settingsPath })
  const refresh = read()
  await earlier.arrived
  earlier.process()

  await user.click(automatic('Aus'))
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expectConfirmed({ on: false })
  await act(async () => {
    earlier.respond()
    await refresh
  })
  await settle()
  expectConfirmed({ on: false })

  server.change((draft) => {
    draft.analysis.delayMinutes = 37
    draft.providers.anthropic.model = 'brief-test-v2'
  })
  await act(read)
  await waitFor(() =>
    expectConfirmed({ on: false, delay: 37, anthropicModel: 'brief-test-v2' }),
  )

  server.setState({
    revision: 3,
    analysis: { automatic: true, delayMinutes: 20 },
  })
  await act(read)
  await waitFor(() =>
    expectConfirmed({ delay: 20, anthropicModel: 'brief-test-v2' }),
  )
  expect(reads()).toEqual([readRequest, readRequest, readRequest, readRequest])
  expect(writes()).toEqual([automaticOff])
})

it('allows a provider change while automatic analysis is saving', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const automaticWrite = server.hold({ method: 'PATCH', path: analysisPath })
  const providerWrite = server.hold({ method: 'PATCH', path: settingsPath })
  await user.click(automatic('Aus'))
  await automaticWrite.arrived
  expect(automatic('An')).toHaveAttribute('aria-disabled', 'true')
  expect(automatic('Aus')).toHaveAttribute('aria-disabled', 'true')
  expect(provider('OpenAI (ChatGPT)')).not.toHaveAttribute(
    'aria-disabled',
    'true',
  )
  await user.click(provider('OpenAI (ChatGPT)'))
  await providerWrite.arrived
  expect(provider('OpenAI (ChatGPT)')).toHaveAttribute('aria-busy', 'true')
  expect(provider('Anthropic (Claude)')).toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expectSelection({ on: false, anthropic: false })
  expect(writes()).toEqual([automaticOff, switchProvider])

  providerWrite.respond()
  expect(
    await screen.findByText('Gespeichert: Briefe gehen an OpenAI (ChatGPT).'),
  ).toBeVisible()
  expect(provider('Anthropic (Claude)')).not.toHaveAttribute(
    'aria-disabled',
    'true',
  )
  expect(automatic('Aus')).toHaveAttribute('aria-busy', 'true')
  automaticWrite.respond()
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expectConfirmed({
    on: false,
    anthropic: false,
    hold: 'Bei OpenAI (ChatGPT) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. 2 Briefe warten.',
  })
  expect(writes()).toEqual([automaticOff, switchProvider])
})

it('locks each model independently and saves the waiting time while the models are saving', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const { anthropicModel, openaiModel, delay, saveDelay } = fields()
  await within(anthropicModel).findByRole('option', { name: 'brief-test-v2' })
  await within(openaiModel).findByRole('option', { name: 'post-test-v2' })
  const anthropicWrite = server.hold({ method: 'PATCH', path: settingsPath })
  await user.selectOptions(anthropicModel, 'brief-test-v2')
  await anthropicWrite.arrived
  expect(anthropicModel).toHaveValue('brief-test-v2')
  expect(anthropicModel).toHaveAttribute('aria-disabled', 'true')
  expect(anthropicModel).toHaveAttribute('aria-busy', 'true')
  expect(openaiModel).not.toHaveAttribute('aria-disabled', 'true')
  await user.selectOptions(anthropicModel, 'brief-test-v1')

  const openaiWrite = server.hold({ method: 'PATCH', path: settingsPath })
  await user.selectOptions(openaiModel, 'post-test-v2')
  await openaiWrite.arrived
  expect(openaiModel).toHaveValue('post-test-v2')
  expect(openaiModel).toHaveAttribute('aria-disabled', 'true')
  expect(openaiModel).toHaveAttribute('aria-busy', 'true')
  expect(delay).toBeEnabled()
  await user.clear(delay)
  await user.type(delay, '25')

  const delayWrite = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(saveDelay)
  await delayWrite.arrived
  expect(delay).toBeDisabled()
  expect(saveDelay).toBeDisabled()
  expect(saveDelay).toHaveAttribute('aria-busy', 'true')
  await user.click(saveDelay)
  const expected = [
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { anthropic: 'brief-test-v2' } },
    },
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { openai: 'post-test-v2' } },
    },
    {
      method: 'PATCH',
      path: '/api/settings/ai/analysis',
      body: { delayMinutes: 25 },
    },
  ]
  expect(writes()).toEqual(expected)
  expectSelection({
    anthropicModel: 'brief-test-v2',
    openaiModel: 'post-test-v2',
    delay: 25,
  })

  anthropicWrite.respond()
  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist brief-test-v2.',
    ),
  ).toBeVisible()
  expect(anthropicModel).not.toHaveAttribute('aria-disabled', 'true')
  expect(openaiModel).toHaveAttribute('aria-disabled', 'true')
  delayWrite.respond()
  expect(
    await screen.findByText(
      'Gespeichert: Wartezeit vor der Analyse: 25 Minuten.',
    ),
  ).toBeVisible()
  expect(delay).toBeEnabled()
  expect(openaiModel).toHaveAttribute('aria-disabled', 'true')
  openaiWrite.respond()
  expect(
    await screen.findByText(
      'Gespeichert: Modell für OpenAI (ChatGPT) ist post-test-v2.',
    ),
  ).toBeVisible()
  expectConfirmed({
    anthropicModel: 'brief-test-v2',
    openaiModel: 'post-test-v2',
    delay: 25,
  })
  expect(openaiModel).not.toHaveAttribute('aria-disabled', 'true')
  expect(writes()).toEqual(expected)
})

it('keeps the waiting time and model editable while an automatic-off write is pending', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const { anthropicModel } = fields()
  await within(anthropicModel).findByRole('option', { name: 'brief-test-v2' })
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(automatic('Aus'))
  await write.arrived
  expect(writes()).toEqual([automaticOff])
  expect(fields().delay).toHaveValue(15)
  expect.soft(fields().delay).toBeEnabled()
  expect(anthropicModel).not.toHaveAttribute('aria-disabled', 'true')
  await user.selectOptions(anthropicModel, 'brief-test-v2')
  expect(
    await screen.findByText(
      'Gespeichert: Modell für Anthropic (Claude) ist brief-test-v2.',
    ),
  ).toBeVisible()
  expect(automatic('Aus')).toHaveAttribute('aria-busy', 'true')
  expect(writes()).toEqual([
    automaticOff,
    {
      method: 'PATCH',
      path: '/api/settings/ai',
      body: { models: { anthropic: 'brief-test-v2' } },
    },
  ])
  write.respond()
  expect(
    await screen.findByText('Gespeichert: Automatische Analyse ist aus.'),
  ).toBeVisible()
  expectConfirmed({ on: false, anthropicModel: 'brief-test-v2' })
})

// Drafts are the user's input, not a promise of PostFuchs: they stay when the
// state turns unclear, next to the last confirmed value.
it('keeps open drafts next to the last confirmed model when a background read fails', async () => {
  const { mount, user, failBackgroundRead, reads, writes } = setup()
  mount()
  await waitForSettings()
  const { anthropicModel, delay } = fields()
  await user.selectOptions(anthropicModel, 'Anderes Modell eintragen …')
  await user.type(
    screen.getByLabelText('Name des Modells für Anthropic (Claude)'),
    'brief-test-entwurf',
  )
  await user.clear(delay)
  await user.type(delay, '35')
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')

  expect(anthropicModel).toHaveDisplayValue('Anderes Modell eintragen …')
  expect(
    screen.getByLabelText('Name des Modells für Anthropic (Claude)'),
  ).toHaveValue('brief-test-entwurf')
  expect(
    evaluation().getByText('zuletzt bestätigt: brief-test-v1'),
  ).toBeVisible()
  expect(delay).toHaveValue(35)
  expect(fields().saveDelay).toBeEnabled()
  expect(reads()).toEqual([readRequest, readRequest])
  expect(writes()).toEqual([])
})

it('keeps the automatic lock after leaving and reopening settings and applies the answer to the new page', async () => {
  const { mount, server, user, writes } = setup()
  const firstPage = mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(automatic('Aus'))
  await write.arrived
  firstPage.unmount()
  const otherPage = mount(<h1>Ablage</h1>)
  expect(screen.getByRole('heading', { name: 'Ablage' })).toBeVisible()
  otherPage.unmount()
  mount()

  await waitFor(() =>
    expect(automatic('Aus')).toHaveAttribute('aria-busy', 'true'),
  )
  expectPending('saving')
  expect(automatic('Aus')).toBeChecked()
  expect(automatic('An')).toHaveAttribute('aria-disabled', 'true')
  await user.click(automatic('An'))
  expect(writes()).toEqual([automaticOff])

  write.respond()
  await waitFor(() => expectConfirmed({ on: false }))
  expect(automatic('An')).not.toHaveAttribute('aria-disabled', 'true')
  expect(writes()).toEqual([automaticOff])
})

const replaceKey = {
  method: 'PUT',
  path: '/api/settings/ai/keys/anthropic',
  body: { apiKey: 'invented-for-test-only-efgh' },
}
const deleteKey = {
  method: 'DELETE',
  path: '/api/settings/ai/keys/anthropic?ifKey=7',
  body: undefined,
}
const confirmDelete = { name: 'Ja, löschen' }

// The confirmation keeps the kind of delete it opened with: a read that
// fails while it is open must not turn it into "whatever key is stored".
it('keeps the confirmed key revision when the state turns unclear while the confirmation is open', async () => {
  const { mount, user, failBackgroundRead, writes } = setup()
  mount()
  await waitForSettings()
  const section = keys('Anthropic (Claude)')
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    section.getByText(
      'Wirklich löschen? Ohne Schlüssel wertet Anthropic (Claude) keine Briefe aus.',
    ),
  ).toBeVisible()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')

  expect(
    section.getByText(
      'Wirklich löschen? Ohne Schlüssel wertet Anthropic (Claude) keine Briefe aus.',
    ),
  ).toBeVisible()
  expect(section.queryByText(/egal welcher/u)).not.toBeInTheDocument()
  await user.click(section.getByRole('button', confirmDelete))
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  expect(writes()).toEqual([deleteKey])
})

it('locks Anthropic deletion during replacement and OpenAI can still save its key', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  const openai = keys('OpenAI (ChatGPT)')
  const remove = anthropic.getByRole('button', { name: 'Schlüssel löschen' })
  await user.type(
    anthropic.getByLabelText('Neuer Schlüssel'),
    'invented-for-test-only-efgh',
  )
  const replacement = server.hold({ method: 'PUT', path: anthropicKeyPath })
  await user.click(
    anthropic.getByRole('button', { name: 'Schlüssel ersetzen' }),
  )
  await replacement.arrived
  expect(anthropic.getByText('Schlüssel wird gespeichert …')).toBeVisible()
  expect(anthropic.getByLabelText('Neuer Schlüssel')).toBeDisabled()
  expect(
    anthropic.getByRole('button', { name: 'Verbindung prüfen' }),
  ).toBeDisabled()
  expect(remove).toBeDisabled()
  await user.click(remove)
  expect(
    openai.getByText('Schlüssel hinterlegt (endet auf …qrst)'),
  ).toBeVisible()
  expect(
    openai.getByRole('button', { name: 'Schlüssel löschen' }),
  ).toBeEnabled()

  await user.type(
    openai.getByLabelText('Neuer Schlüssel'),
    'invented-for-test-only-uvwx',
  )
  await user.click(openai.getByRole('button', { name: 'Schlüssel ersetzen' }))
  expect(
    await openai.findByText('Schlüssel hinterlegt (endet auf …uvwx)'),
  ).toBeVisible()
  const expected = [
    replaceKey,
    {
      method: 'PUT',
      path: '/api/settings/ai/keys/openai',
      body: { apiKey: 'invented-for-test-only-uvwx' },
    },
  ]
  expect(writes()).toEqual(expected)

  replacement.respond()
  expect(
    await anthropic.findByText('Schlüssel hinterlegt (endet auf …efgh)'),
  ).toBeVisible()
  expect(remove).toBeEnabled()
  expectConfirmed({
    anthropicKey: 'Schlüssel hinterlegt (endet auf …efgh)',
    openaiKey: 'Schlüssel hinterlegt (endet auf …uvwx)',
  })
  expect(writes()).toEqual(expected)
})

// Letters go to the provider in use; deleting the other one's key changes
// nothing about where they go.
it('promises nothing about letters when it deletes the key of the provider not in use', async () => {
  const { mount, user } = setup({
    ...initial,
    activeProvider: 'openai',
    providers: {
      ...initial.providers,
      anthropic: { ...initial.providers.anthropic, environmentFallback: true },
    },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    anthropic.getByText(
      'Wirklich löschen? Danach nutzt PostFuchs wieder den Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY).',
    ),
  ).toBeVisible()
})

it('deletes only the confirmed key revision and locks replacement for that provider', async () => {
  const { mount, server, user, writes } = setup({
    ...initial,
    providers: {
      ...initial.providers,
      anthropic: { ...initial.providers.anthropic, environmentFallback: true },
    },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  const openai = keys('OpenAI (ChatGPT)')
  await user.type(
    anthropic.getByLabelText('Neuer Schlüssel'),
    'invented-for-test-only-efgh',
  )
  await user.click(anthropic.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    anthropic.getByText(
      'Wirklich löschen? Danach nutzt PostFuchs wieder den Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY), und Briefe gehen weiter an Anthropic (Claude).',
    ),
  ).toBeVisible()
  const deletion = server.hold({
    method: 'DELETE',
    path: '/api/settings/ai/keys/anthropic?ifKey=7',
  })
  await user.click(anthropic.getByRole('button', confirmDelete))
  await deletion.arrived
  expect(writes()).toEqual([deleteKey])
  const replace = anthropic.getByRole('button', { name: 'Schlüssel ersetzen' })
  expect(replace).toBeDisabled()
  expect(anthropic.getByLabelText('Neuer Schlüssel')).toBeDisabled()
  expect(
    anthropic.getByRole('button', { name: 'Verbindung prüfen' }),
  ).toBeDisabled()
  expect(
    anthropic.getByText('Schlüssel wird gelöscht …', { selector: 'p' }),
  ).toBeVisible()
  expect(openai.getByLabelText('Neuer Schlüssel')).toBeEnabled()
  expect(
    openai.getByRole('button', { name: 'Verbindung prüfen' }),
  ).toBeEnabled()
  expect(
    openai.getByRole('button', { name: 'Schlüssel löschen' }),
  ).toBeEnabled()
  await user.click(replace)

  deletion.respond()
  expect(
    await screen.findByText(
      'Gespeichert: Schlüssel für Anthropic (Claude) gelöscht.',
    ),
  ).toBeVisible()
  expectConfirmed({
    anthropicKey: 'Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY)',
  })
  expect(
    anthropic.getByRole('button', { name: 'Schlüssel speichern' }),
  ).toBeEnabled()
  expect(writes()).toEqual([deleteKey])
})

it('asks before deleting whichever key the provider has while the settings are unclear', async () => {
  const { mount, user, failBackgroundRead, writes, reads } = setup()
  mount()
  await waitForSettings()
  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  const section = keys('Anthropic (Claude)')
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    section.getByText(
      'Wirklich löschen? Löscht den Schlüssel für Anthropic (Claude), egal welcher gerade gespeichert ist.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([])
  await user.click(section.getByRole('button', confirmDelete))
  expect(await screen.findByText(unconfirmed)).toBeVisible()
  expect(await section.findByText('Kein Schlüssel hinterlegt')).toBeVisible()
  expect(writes()).toEqual([
    {
      method: 'DELETE',
      path: '/api/settings/ai/keys/anthropic?ifKey=any',
      body: undefined,
    },
  ])
  // The read after the write ends "unklar" (#297).
  await waitFor(() =>
    expect(reads()).toEqual([readRequest, readRequest, readRequest]),
  )
  await waitFor(() =>
    expect(evaluation().queryByText('Stand unklar')).not.toBeInTheDocument(),
  )
})

// A refusal names the state it was decided on: the page shows the
// replacement key at once, without a read of its own and without a state in
// between, and the confirmation closes.
it('shows the replacement key from the conflict answer without deleting it', async () => {
  const { mount, server, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const section = keys('Anthropic (Claude)')
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  server.change((draft) => {
    draft.revision = 13
    draft.providers.anthropic.keyHint = 'efgh'
    draft.providers.anthropic.keyRevision = 13
  })
  await user.click(section.getByRole('button', confirmDelete))
  expect(
    await screen.findByText(
      'Nicht gespeichert: Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.',
    ),
  ).toBeVisible()
  await settle()
  expectConfirmed({ anthropicKey: 'Schlüssel hinterlegt (endet auf …efgh)' })
  expect(section.queryByRole('button', confirmDelete)).not.toBeInTheDocument()
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([deleteKey])
})

// A late write answer from before the conflict must not bring back what the
// conflict answer already showed to be outdated.
it('keeps the state of a conflict answer when an older write answer arrives later', async () => {
  const { mount, server, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const change = server.hold({ method: 'PATCH', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await change.arrived
  change.process()
  // Another tab switches back and replaces the key.
  server.change((draft) => {
    draft.revision = 15
    draft.activeProvider = 'anthropic'
    draft.providers.anthropic.keyHint = 'efgh'
    draft.providers.anthropic.keyRevision = 15
  })
  const section = keys('Anthropic (Claude)')
  // A read would not come back: only the conflict answer can tell the state.
  server.hold({ method: 'GET', path: settingsPath })
  await user.click(section.getByRole('button', { name: 'Schlüssel löschen' }))
  await user.click(section.getByRole('button', confirmDelete))
  expect(
    await screen.findByText(
      'Nicht gespeichert: Der Schlüssel wurde inzwischen geändert, deshalb hat PostFuchs nichts gelöscht. Sieh dir den neuen Stand an und lösche ihn bei Bedarf noch einmal.',
    ),
  ).toBeVisible()

  change.respond()
  expect(
    await screen.findByText(
      'Gespeichert. Inzwischen wurde noch einmal geändert. Angezeigt ist der neueste Stand.',
    ),
  ).toBeVisible()
  await settle()
  expectConfirmed({ anthropicKey: 'Schlüssel hinterlegt (endet auf …efgh)' })
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([switchProvider, deleteKey])
})

it('shows the new hold from the conflict answer and retries it', async () => {
  const { mount, server, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const { retry } = fields()
  server.change((draft) => {
    draft.revision = 13
  })
  server.setHold({
    reason: 'request_format',
    run: 43,
    retrying: false,
    revision: 0,
  })
  await user.click(retry)
  const oldRetry = {
    method: 'POST',
    path: '/api/settings/ai/hold/retry',
    body: { run: 42, revision: 0 },
  }
  expect(
    await evaluation().findByText(
      'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
    ),
  ).toBeVisible()
  const newReason =
    'Anthropic (Claude) lehnt die Anfragen von PostFuchs ab, weil ihr Aufbau nicht zu seinen Regeln passt.'
  await settle()
  expectConfirmed({ hold: newReason })
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([oldRetry])

  await user.click(retry)
  expect(
    await evaluation().findByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  expectConfirmed({ hold: newReason, retrying: true })
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([
    oldRetry,
    {
      method: 'POST',
      path: '/api/settings/ai/hold/retry',
      body: { run: 43, revision: 0 },
    },
  ])
})

// Trash and restore in another tab keep the hold but change its letter: the
// first click names the state shown before and sends nothing; the refusal
// brings the new state, so the second click sends the letter (#293).
it('retries the same hold with the new state of its letter from the conflict answer', async () => {
  const { mount, server, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const { retry } = fields()
  server.setHold({ reason: 'billing', run: 42, retrying: false, revision: 2 })
  await user.click(retry)
  const oldRetry = {
    method: 'POST',
    path: '/api/settings/ai/hold/retry',
    body: { run: 42, revision: 0 },
  }
  expect(
    await evaluation().findByText(
      'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
    ),
  ).toBeVisible()
  await settle()
  expectConfirmed()
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([oldRetry])

  await user.click(retry)
  expect(
    await evaluation().findByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  expectConfirmed({ retrying: true })
  expect(reads()).toEqual([readRequest])
  expect(writes()).toEqual([
    oldRetry,
    {
      method: 'POST',
      path: '/api/settings/ai/hold/retry',
      body: { run: 42, revision: 2 },
    },
  ])
})

it('explains why a server-reported retry is locked and refuses retry while the read state is unclear', async () => {
  const { mount, user, failBackgroundRead, writes } = setup({
    ...initial,
    analysisHold: { reason: 'billing', run: 42, retrying: true, revision: 0 },
  })
  mount()
  await waitForSettings()
  const { retry } = fields()
  expectConfirmed({ retrying: true })
  expect(
    evaluation().getByText(
      'Der Brief wird gerade erneut geschickt. Danach geht „Erneut versuchen“ wieder.',
    ),
  ).toBeVisible()
  await user.click(retry)
  expect(writes()).toEqual([])

  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  expectUnclear()
  expect(
    evaluation().getByText('Gesperrt, solange der Stand unklar ist.'),
  ).toBeVisible()
  await user.click(retry)
  expect(writes()).toEqual([])
})

const offlineMessage =
  'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.'

const offlineCases = [
  {
    name: 'automatic analysis',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(automatic('Aus'))
    },
  },
  {
    name: 'provider',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(fields().openai)
    },
  },
  {
    name: 'model',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      const { anthropicModel } = fields()
      await within(anthropicModel).findByRole('option', {
        name: 'brief-test-v2',
      })
      await user.selectOptions(anthropicModel, 'brief-test-v2')
    },
  },
  {
    name: 'waiting time',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      const { delay, saveDelay } = fields()
      await user.clear(delay)
      await user.type(delay, '25')
      await user.click(saveDelay)
    },
    delay: 25,
  },
  {
    name: 'key replacement',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      const section = keys('Anthropic (Claude)')
      await user.type(
        section.getByLabelText('Neuer Schlüssel'),
        'invented-for-test-only-efgh',
      )
      await user.click(
        section.getByRole('button', { name: 'Schlüssel ersetzen' }),
      )
    },
    // The key form keeps the refusal of every credential form, unchanged.
    message:
      'Keine Verbindung. Versuch es noch einmal, wenn du wieder online bist.',
  },
  {
    name: 'key deletion',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      const section = keys('Anthropic (Claude)')
      await user.click(
        section.getByRole('button', { name: 'Schlüssel löschen' }),
      )
      await user.click(section.getByRole('button', confirmDelete))
    },
  },
  {
    name: 'retry',
    change: async (user: ReturnType<typeof userEvent.setup>) => {
      await user.click(fields().retry)
    },
  },
]

it.each(offlineCases)(
  'refuses $name offline and sends nothing after reconnection',
  async ({ change, delay, message }) => {
    const { mount, client, user, writes, reads } = setup()
    mount()
    await waitForSettings()
    expectConfirmed()
    act(() => onlineManager.setOnline(false))

    await change(user)
    const error = await screen.findByText(/Keine Verbindung\./u)
    expect.soft(error).toHaveTextContent(message ?? offlineMessage)
    expectConfirmed({ delay })
    expect(reads()).toEqual([readRequest])
    expect(writes()).toEqual([])

    await act(async () => {
      onlineManager.setOnline(true)
      await client.resumePausedMutations()
    })
    expectConfirmed({ delay })
    expect(writes()).toEqual([])
  },
)

it('shows uncertainty with a locked retry in the hold banner on another page', async () => {
  const { mount, failBackgroundRead, reads, writes } = setup(initial, '/ablage')
  mount(<AnalysisBanner />)
  expect(await screen.findByText('Analyse angehalten')).toBeVisible()
  expect(screen.getByRole('button', { name: 'Erneut versuchen' })).toBeEnabled()
  await failBackgroundRead()

  expect(await screen.findByText(unknownHold)).toBeVisible()
  expect(screen.queryByText(/Guthaben aufgebraucht/u)).not.toBeInTheDocument()
  expect(
    screen.getByRole('link', { name: 'Zu den Einstellungen' }),
  ).toHaveAttribute('href', '/einstellungen/ki')
  expect(reads()).toEqual([readRequest, readRequest])
  const retry = screen.getByRole('button', { name: 'Erneut versuchen' })
  expect(retry).toBeDisabled()
  expect(
    screen.getByText('Gesperrt, solange der Stand unklar ist.'),
  ).toBeVisible()
  expect(writes()).toEqual([])
})

it('keeps a retrying hold when an earlier read with the same revision arrives afterward', async () => {
  const { mount, server, read, user, writes, reads } = setup()
  mount()
  await waitForSettings()
  const check = server.hold({ method: 'GET', path: settingsPath })
  const refresh = read()
  await check.arrived
  check.process()

  await user.click(fields().retry)
  expect(
    await evaluation().findByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  expectConfirmed({ retrying: true })
  await act(async () => {
    check.respond()
    await refresh
  })
  await settle()
  expectConfirmed({ retrying: true })
  expect(writes()).toEqual([
    {
      method: 'POST',
      path: '/api/settings/ai/hold/retry',
      body: { run: 42, revision: 0 },
    },
  ])
  expect(reads()).toEqual([readRequest, readRequest])
})

it('locks retry in the banner after leaving settings while a provider change is still open', async () => {
  const { mount, server, user, writes } = setup(initial, '/ablage')
  const settingsPage = mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await write.arrived
  settingsPage.unmount()
  mount(<AnalysisBanner />)

  expect(await screen.findByText(pendingHold)).toBeVisible()
  const retry = screen.getByRole('button', { name: 'Erneut versuchen' })
  expect(retry).toBeDisabled()
  expect(
    screen.getByText(
      'Gesperrt, bis der Wechsel von Anbieter oder Modell gespeichert ist.',
    ),
  ).toBeVisible()
  await user.click(retry)
  expect(writes()).toEqual([switchProvider])

  write.respond()
  expect(
    await screen.findByText(
      'Bei OpenAI (ChatGPT) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. 2 Briefe warten.',
      { exact: false },
    ),
  ).toBeVisible()
  expect(retry).toBeEnabled()
  expect(writes()).toEqual([switchProvider])
})

// An older write answer must not end "unklar" while a later write has no
// answer: the page would confirm the old provider the server no longer uses.
it('stays unclear after a failed provider switch when an older write answer arrives, until a new read', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const { delay, saveDelay } = fields()
  await user.clear(delay)
  await user.type(delay, '25')
  const delayWrite = server.hold({ method: 'PATCH', path: analysisPath })
  await user.click(saveDelay)
  await delayWrite.arrived
  delayWrite.process()

  const switchWrite = server.hold({ method: 'PATCH', path: settingsPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await switchWrite.arrived
  switchWrite.fail('network-after-processing')
  await check.arrived
  check.fail('network')
  await evaluation().findByText('Stand unklar')

  // The old answer arrives; the read it starts is held.
  const next = server.hold({ method: 'GET', path: settingsPath })
  delayWrite.respond()
  await next.arrived
  await settle()
  // Still unclear: no provider shown as chosen, the saved delay shown.
  expect(evaluation().getByText('Stand unklar')).toBeVisible()
  expect(fields().anthropic).not.toBeChecked()
  expect(fields().openai).not.toBeChecked()
  expect(fields().delay).toHaveValue(25)

  next.respond()
  await waitFor(() =>
    expect(evaluation().queryByText('Stand unklar')).not.toBeInTheDocument(),
  )
  expectConfirmed({
    anthropic: false,
    delay: 25,
    hold: 'Bei OpenAI (ChatGPT) ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht. 2 Briefe warten.',
  })
  expect(writes()).toEqual([
    { method: 'PATCH', path: analysisPath, body: { delayMinutes: 25 } },
    switchProvider,
  ])
})

// The hold changes without a write, so only the server's order tells which
// answer is newer: a read started later but handled before the refusal must
// not bring back the old hold.
it('keeps the new hold of a refusal when a read handled before it arrives later', async () => {
  const { mount, server, user, read, writes } = setup()
  mount()
  await waitForSettings()
  const retry = server.hold({
    method: 'POST',
    path: '/api/settings/ai/hold/retry',
  })
  await user.click(fields().retry)
  await retry.arrived
  const late = server.hold({ method: 'GET', path: settingsPath })
  const refresh = read()
  await late.arrived
  late.process()
  server.setHold({
    reason: 'request_format',
    run: 43,
    retrying: false,
    revision: 0,
  })
  retry.respond()
  expect(
    await evaluation().findByText(
      'Der Stand der Analyse hat sich inzwischen geändert, deshalb hat PostFuchs keinen Brief geschickt. Sieh dir den neuen Stand an, bevor du es erneut versuchst.',
    ),
  ).toBeVisible()
  late.respond()
  await refresh
  await settle()
  const newReason =
    'Anthropic (Claude) lehnt die Anfragen von PostFuchs ab, weil ihr Aufbau nicht zu seinen Regeln passt.'
  expectConfirmed({ hold: newReason })

  await user.click(fields().retry)
  await waitFor(() =>
    expect(writes()).toEqual([
      {
        method: 'POST',
        path: '/api/settings/ai/hold/retry',
        body: { run: 42, revision: 0 },
      },
      {
        method: 'POST',
        path: '/api/settings/ai/hold/retry',
        body: { run: 43, revision: 0 },
      },
    ]),
  )
})

it('keeps "retrying" from the retry answer when a read handled before it arrives later', async () => {
  const { mount, server, user, read } = setup()
  mount()
  await waitForSettings()
  const retry = server.hold({
    method: 'POST',
    path: '/api/settings/ai/hold/retry',
  })
  await user.click(fields().retry)
  await retry.arrived
  const late = server.hold({ method: 'GET', path: settingsPath })
  const refresh = read()
  await late.arrived
  late.process()
  retry.respond()
  expect(
    await evaluation().findByText(
      'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.',
    ),
  ).toBeVisible()
  late.respond()
  await refresh
  await settle()
  expectConfirmed({ retrying: true })
  expect(fields().retry).toBeDisabled()
})

// While the page checks its state after a failed write, the last confirmed
// "An" may be outdated: it shows as not chosen, so a click on it is sent.
it('shows no automatic analysis chosen while the page checks, and sends a click on the old value', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: settingsPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await write.arrived
  write.fail(500)
  await check.arrived
  await evaluation().findByText(checkingText, { exact: false })
  expect(automatic('An')).not.toBeChecked()
  expect(automatic('Aus')).not.toBeChecked()

  await user.click(automatic('An'))
  expect(writes()).toEqual([
    switchProvider,
    { method: 'PATCH', path: analysisPath, body: { automatic: true } },
  ])
  check.respond()
  await waitFor(() => expectConfirmed())
})

it('names no destination in an open delete confirmation while the page checks', async () => {
  const { mount, server, user } = setup({
    ...initial,
    providers: {
      ...initial.providers,
      anthropic: { ...initial.providers.anthropic, environmentFallback: true },
    },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Schlüssel löschen' }))
  expect(
    anthropic.getByText(
      'Wirklich löschen? Danach nutzt PostFuchs wieder den Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY), und Briefe gehen weiter an Anthropic (Claude).',
    ),
  ).toBeVisible()
  const write = server.hold({ method: 'PATCH', path: settingsPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await write.arrived
  write.fail(500)
  await check.arrived
  await evaluation().findByText(checkingText, { exact: false })
  expect(
    anthropic.getByText(
      'Wirklich löschen? Danach nutzt PostFuchs wieder den Schlüssel aus der Server-Umgebung (ANTHROPIC_API_KEY).',
    ),
  ).toBeVisible()
  check.respond()
})

// "Schlüssel löschen" waits for nothing but the write it takes back.
it('deletes a key while its connection check runs, and drops the check result for the deleted key', async () => {
  const success = 'Verbindung klappt. Der Schlüssel gilt.'
  const { mount, server, user, writes } = setup(initial, '/einstellungen/ki', {
    anthropic: { result: 'ok', message: success },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  const verify = server.hold({
    method: 'POST',
    path: '/api/settings/ai/keys/anthropic/check',
  })
  await user.click(anthropic.getByRole('button', { name: 'Verbindung prüfen' }))
  await verify.arrived
  const remove = anthropic.getByRole('button', { name: 'Schlüssel löschen' })
  expect(remove).toBeEnabled()
  await user.click(remove)
  const yes = anthropic.getByRole('button', confirmDelete)
  expect(yes).toBeEnabled()
  await user.click(yes)
  expect(
    await screen.findByText(
      'Gespeichert: Schlüssel für Anthropic (Claude) gelöscht.',
    ),
  ).toBeVisible()
  expect(writes()).toEqual([
    { method: 'POST', path: '/api/settings/ai/keys/anthropic/check' },
    deleteKey,
  ])
  verify.respond()
  await settle()
  expect(anthropic.queryByText(success)).not.toBeInTheDocument()
})

it('hides a successful key check while the key is being deleted', async () => {
  const success = 'Verbindung klappt. Der Schlüssel gilt.'
  const { mount, server, user } = setup(initial, '/einstellungen/ki', {
    anthropic: { result: 'ok', message: success },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(await anthropic.findByText(success)).toBeVisible()
  const deletion = server.hold({
    method: 'DELETE',
    path: '/api/settings/ai/keys/anthropic?ifKey=7',
  })
  await user.click(anthropic.getByRole('button', { name: 'Schlüssel löschen' }))
  await user.click(anthropic.getByRole('button', confirmDelete))
  await deletion.arrived
  await settle()
  expect(anthropic.queryByText(success)).not.toBeInTheDocument()
  deletion.respond()
})

// "Unklar" makes no promise: the letter may have gone out or the hold may
// have changed meanwhile (#297).
it('drops the retry note while the state is unclear', async () => {
  const { mount, user, failBackgroundRead } = setup()
  mount()
  await waitForSettings()
  await user.click(fields().retry)
  const note =
    'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.'
  expect(await evaluation().findByText(note)).toBeVisible()

  await failBackgroundRead()
  await evaluation().findByText('Stand unklar')
  await settle()
  expect(evaluation().queryByText(note)).not.toBeInTheDocument()
})

// While the page checks after a failed switch, the provider sent is not
// shown as chosen: whether it holds is what the check tells (#297).
it('chooses no provider while it checks after a failed switch', async () => {
  const { mount, server, user, writes } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: settingsPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(provider('OpenAI (ChatGPT)'))
  await write.arrived
  expect(provider('OpenAI (ChatGPT)')).toBeChecked()
  write.fail(500)
  await check.arrived
  await evaluation().findByText(checkingText, { exact: false })
  expect(provider('OpenAI (ChatGPT)')).not.toBeChecked()
  expect(provider('Anthropic (Claude)')).not.toBeChecked()
  check.respond()
  await waitFor(() => expectConfirmed())
  expect(provider('Anthropic (Claude)')).toBeChecked()
  expect(writes()).toEqual([switchProvider])
})

// A restart can bring another key from the server's environment with the
// same model, source and change time: a check result does not carry over.
it('drops a successful key check after a restart of the server', async () => {
  const success = 'Verbindung klappt. Der Schlüssel gilt.'
  const { mount, server, user, read } = setup(initial, '/einstellungen/ki', {
    anthropic: { result: 'ok', message: success },
  })
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(await anthropic.findByText(success)).toBeVisible()

  server.change((draft) => {
    draft.served = { boot: 'b2', seq: 1 }
  })
  await act(read)
  await waitFor(() => expectConfirmed())
  await settle()
  expect(anthropic.queryByText(success)).not.toBeInTheDocument()
})

// An answer without success (an overloaded provider, say) leaves the same
// hold without "retrying": the note must not promise the letter is on its way.
it('drops the retry note when the same hold is no longer retrying', async () => {
  const { mount, server, read, user } = setup()
  mount()
  await waitForSettings()
  await user.click(fields().retry)
  const note =
    'Ein Brief wird erneut geschickt. Klappt es, folgen die übrigen von selbst.'
  expect(await evaluation().findByText(note)).toBeVisible()

  server.setHold({ reason: 'billing', run: 42, retrying: false, revision: 0 })
  await act(read)
  await settle()
  expectConfirmed()
  expect(evaluation().queryByText(note)).not.toBeInTheDocument()
})

// Two key saves can share a time stamp: the key's revision tells them apart,
// so a check result or the "key stays" note never carries over to the new key.
function sameTimeSetup() {
  const success = 'Verbindung klappt. Der Schlüssel gilt.'
  const changed = { at: '2026-11-22T05:00:00.000Z', by: 'Zora.Test' }
  const page = setup(
    {
      ...initial,
      providers: {
        ...initial.providers,
        anthropic: { ...initial.providers.anthropic, keyChanged: changed },
      },
    },
    '/einstellungen/ki',
    { anthropic: { result: 'ok', message: success } },
  )
  async function replaceInSameMillisecond() {
    page.server.change((draft) => {
      draft.providers.anthropic.keyHint = 'efgh'
      draft.providers.anthropic.keyRevision = 13
      draft.providers.anthropic.keyChanged = changed
    })
    await act(page.read)
    expect(
      await keys('Anthropic (Claude)').findByText(
        'Schlüssel hinterlegt (endet auf …efgh)',
      ),
    ).toBeVisible()
    await settle()
  }
  return { ...page, success, replaceInSameMillisecond }
}

it('drops a check result when a key is replaced in the same millisecond', async () => {
  const { mount, user, success, replaceInSameMillisecond } = sameTimeSetup()
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(anthropic.getByRole('button', { name: 'Verbindung prüfen' }))
  expect(await anthropic.findByText(success)).toBeVisible()
  await replaceInSameMillisecond()
  expect(anthropic.queryByText(success)).not.toBeInTheDocument()
})

it('drops the "key stays" note when a key is replaced in the same millisecond', async () => {
  const { mount, user, replaceInSameMillisecond } = sameTimeSetup()
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(
    anthropic.getByRole('button', { name: 'Schlüssel ersetzen' }),
  )
  expect(
    anthropic.getByText(/Der gespeicherte Schlüssel bleibt unverändert/u),
  ).toBeVisible()
  await replaceInSameMillisecond()
  expect(
    anthropic.queryByText(/Der gespeicherte Schlüssel bleibt unverändert/u),
  ).not.toBeInTheDocument()
})

// The check after a failed write may meet a restarted server: its answer is
// shown, but does not confirm the state, so the note does not say so (#297).
it('does not call the state confirmed when the check after a failed write meets a restarted server', async () => {
  const { mount, server, user } = setup()
  mount()
  await waitForSettings()
  const write = server.hold({ method: 'PATCH', path: analysisPath })
  const check = server.hold({ method: 'GET', path: settingsPath })
  await user.click(automatic('Aus'))
  await write.arrived
  write.fail(500)
  await check.arrived
  server.change((draft) => {
    draft.served = { boot: 'b2', seq: 1 }
  })
  check.respond()
  expect(
    await screen.findByText(
      'Unklar, ob das gespeichert wurde. PostFuchs liest den Stand gerade neu.',
    ),
  ).toBeVisible()
  expect(
    screen.queryByText(/Angezeigt ist jetzt der Stand von PostFuchs/u),
  ).not.toBeInTheDocument()
  // The read it starts confirms the new run's state.
  await waitFor(() => expectConfirmed())
})

// A restart may bring another key from the server's environment with the
// same revision: the provider's model list is asked again (#297).
it('asks for the model list again after a restart of the server', async () => {
  const { mount, server, read } = setup()
  mount()
  await waitForSettings()
  const modelReads = () =>
    server.requests.filter(
      ({ path }) => path === '/api/settings/ai/models/anthropic',
    ).length
  await waitFor(() => expect(modelReads()).toBe(1))

  server.change((draft) => {
    draft.served = { boot: 'b2', seq: 1 }
  })
  await act(read)
  await waitFor(() => expectConfirmed())
  await waitFor(() => expect(modelReads()).toBe(2))
})

// A refusal says what still holds only while the state is confirmed. A
// conflict carries a state the page takes over, but after a failed read it
// stays unclear: "Briefe gehen weiterhin an …" would be a promise (#297).
// The read the conflict starts is held, so the note is written while unclear
// (once that read is back, the state is confirmed again).
it.each([
  {
    unclear: false,
    note: 'Nicht gespeichert: Inzwischen wurde etwas geändert. Briefe gehen weiterhin an Anthropic (Claude).',
  },
  {
    unclear: true,
    note: 'Nicht gespeichert: Inzwischen wurde etwas geändert.',
  },
])(
  'names what still holds after a conflict only while confirmed (unclear: $unclear)',
  async ({ unclear, note }) => {
    const { mount, server, user, failBackgroundRead } = setup()
    // The server refuses the switch and names the state it decided on.
    vi.stubGlobal('fetch', ((input, init) =>
      init?.method === 'PATCH' && String(input) === settingsPath
        ? Promise.resolve(
            Response.json(
              {
                message: 'Inzwischen wurde etwas geändert.',
                settings: {
                  ...initial,
                  served: { boot: initial.served.boot, seq: 900 },
                },
              },
              { status: 409 },
            ),
          )
        : server.fetch(input, init)) satisfies typeof fetch)
    mount()
    await waitForSettings()
    if (unclear) {
      await failBackgroundRead()
      await evaluation().findByText('Stand unklar')
    }
    const reread = unclear
      ? server.hold({ method: 'GET', path: settingsPath })
      : undefined
    await user.click(provider('OpenAI (ChatGPT)'))
    expect(await screen.findByText(note)).toBeVisible()
    if (reread) {
      await reread.arrived
      reread.respond()
      await waitFor(() =>
        expect(
          evaluation().queryByText('Stand unklar'),
        ).not.toBeInTheDocument(),
      )
    }
  },
)

// A restart can bring another key from the server's environment with the
// same source and key state: the note about the unchanged key belonged to
// the key before (#297).
it('drops the note about the unchanged key after a restart of the server', async () => {
  const { mount, server, user, read } = setup()
  mount()
  await waitForSettings()
  const anthropic = keys('Anthropic (Claude)')
  await user.click(
    anthropic.getByRole('button', { name: 'Schlüssel ersetzen' }),
  )
  const note =
    'Du hast keinen neuen Schlüssel eingetragen. Der gespeicherte Schlüssel bleibt unverändert.'
  expect(await anthropic.findByText(note)).toBeVisible()

  server.change((draft) => {
    draft.served = { boot: 'b2', seq: 1 }
  })
  await act(read)
  await waitFor(() => expectConfirmed())
  await settle()
  expect(anthropic.queryByText(note)).not.toBeInTheDocument()
})
