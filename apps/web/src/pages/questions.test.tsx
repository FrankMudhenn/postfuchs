import '@testing-library/jest-dom/vitest'
import type { SessionResponse } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import {
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Link, Route, Routes } from 'react-router'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RequireAuth } from '@/components/protected-layout'
import { browserPage, endPage, sessionKey } from '@/lib/api'
import { QuestionsPage } from './questions'

const session: SessionResponse = {
  account: { id: 4, username: 'erika', displayName: 'Erika' },
  setupRequired: false,
  csrfToken: 'test-token',
  timeZone: 'Europe/Berlin',
  sourceUrl: 'https://example.org/postfuchs',
} as SessionResponse

const strom = {
  documentId: 12,
  subject: 'Jahresabrechnung Strom 2026',
  senderName: 'Stadtwerke Musterstadt',
  letterDate: '2026-11-20',
}
const abschlag = {
  documentId: 7,
  subject: 'Abschlagsplan',
  senderName: 'Stadtwerke Musterstadt',
  letterDate: '2026-02-03',
}

const answer = {
  result: 'answer',
  answer:
    'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
  sources: [strom],
  usedLetters: [strom, abschlag],
  excludedMatches: 2,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  cost: { currency: 'USD', microUsd: 18450 },
}

function Shell() {
  const { data } = useQuery<SessionResponse>({
    queryKey: sessionKey,
    enabled: false,
  })
  return (
    <Routes>
      <Route path="/anmelden" element={<p>Anmeldeseite</p>} />
      <Route element={<RequireAuth session={data!} />}>
        <Route
          path="/fragen"
          element={
            <>
              <Link to="/anderswo">Woanders hin</Link>
              <Link to="/fragen">Zu den Fragen</Link>
              <QuestionsPage />
            </>
          }
        />
        <Route
          path="/anderswo"
          element={<Link to="/fragen">Zurück zu den Fragen</Link>}
        />
        <Route path="/ablage/:id" element={<p>Briefseite</p>} />
      </Route>
    </Routes>
  )
}

function renderPage(fetchMock: typeof fetch) {
  vi.stubGlobal('fetch', fetchMock)
  const client = new QueryClient()
  client.setQueryData(sessionKey, session)
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/fragen']}>
        <Shell />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return client
}

function respond(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => Response.json(body, { status }))
}

async function ask(text: string) {
  const user = userEvent.setup()
  await user.type(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    text,
  )
  await user.click(screen.getByRole('button', { name: 'Fragen' }))
  return user
}

function questionCard(question: string) {
  return within(
    screen.getByRole('region', { name: `Deine Frage: ${question}` }),
  )
}

beforeEach(() => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE'])
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  onlineManager.setOnline(true)
  localStorage.clear()
  sessionStorage.clear()
})

it('shows the introduction, the hint and the page heading', () => {
  renderPage(respond(answer))
  expect(
    screen.getByRole('heading', { level: 1, name: 'Fragen an deine Briefe' }),
  ).toBeVisible()
  expect(
    screen.getByText(
      'PostFuchs sucht zuerst bei dir zu Hause. An die KI gehen nur passende Ausschnitte aus Briefen, die sie schon ausgewertet hat. Private Briefe und deine Notizen bleiben draußen.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveAccessibleDescription(
    'Fragen und Antworten werden nicht gespeichert. 0 von 500 Zeichen',
  )
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveAttribute('maxLength', '500')
})

it('sends the trimmed question and shows the answer with its letters, cost and excluded matches', async () => {
  const fetchMock = respond(answer)
  renderPage(fetchMock)
  await ask('  Wann muss ich die Stromrechnung bezahlen?  ')

  const card = questionCard('Wann muss ich die Stromrechnung bezahlen?')
  expect(
    await card.findByText(
      'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
    ),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledTimes(1)
  expect(fetchMock).toHaveBeenCalledWith(
    '/api/questions',
    expect.objectContaining({
      method: 'POST',
      body: '{"question":"Wann muss ich die Stromrechnung bezahlen?"}',
    }),
  )

  const sources = within(
    card.getByRole('heading', { level: 3, name: 'Aus diesen Briefen' })
      .parentElement!,
  )
  expect(
    sources.getByRole('link', { name: 'Jahresabrechnung Strom 2026' }),
  ).toHaveAttribute('href', '/ablage/12')
  expect(sources.getByText('Stadtwerke Musterstadt')).toBeVisible()
  expect(sources.getByText('20.11.2026')).toBeVisible()
  expect(sources.queryByText('Abschlagsplan')).toBeNull()

  expect(
    card.getByText(
      '2 weitere passende Briefe wurden nicht einbezogen, weil sie privat sind oder von diesem Anbieter noch nicht ausgewertet wurden.',
    ),
  ).toBeVisible()
  expect(card.getByText(/^Kosten dieser Frage: 0,02\s\$$/u)).toBeVisible()

  // The answer takes the focus; the field is empty for the next question.
  expect(
    card.getByRole('heading', {
      level: 2,
      name: 'Deine Frage: Wann muss ich die Stromrechnung bezahlen?',
    }),
  ).toHaveFocus()
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveValue('')

  const used = card.getByText('An die KI gegangen: 2 Briefe')
  expect(used.closest('details')).not.toHaveAttribute('open')
  await userEvent.setup().click(used)
  expect(card.getByRole('link', { name: 'Abschlagsplan' })).toHaveAttribute(
    'href',
    '/ablage/7',
  )
  expect(card.getByText('03.02.2026')).toBeVisible()
  expect(
    card.getByText('Anbieter: Anthropic (Claude), Modell: claude-opus-5-5'),
  ).toBeVisible()
})

it('says when the letters gave nothing for the answer, in the singular, with unknown cost', async () => {
  renderPage(
    respond({
      ...answer,
      answer: 'Dazu steht in deinen Briefen nichts.',
      sources: [],
      usedLetters: [abschlag],
      excludedMatches: 1,
      cost: { currency: 'USD', microUsd: null },
    }),
  )
  await ask('Wie hoch ist der Grundpreis?')
  const card = questionCard('Wie hoch ist der Grundpreis?')
  expect(
    await card.findByText('Dazu steht in deinen Briefen nichts.'),
  ).toBeVisible()
  expect(
    card.getByText(
      'In den Briefen, die an die KI gingen, stand dazu nichts Passendes.',
    ),
  ).toBeVisible()
  expect(card.queryByRole('heading', { name: 'Aus diesen Briefen' })).toBeNull()
  expect(card.getByText('An die KI gegangen: 1 Brief')).toBeVisible()
  expect(
    card.getByText(
      '1 weiterer passender Brief wurde nicht einbezogen, weil er privat ist oder von diesem Anbieter noch nicht ausgewertet wurde.',
    ),
  ).toBeVisible()
  expect(card.getByText('Kosten dieser Frage: unbekannt')).toBeVisible()
})

it('says that nothing was found and nothing was sent', async () => {
  renderPage(respond({ result: 'no-matches', excludedMatches: 0 }))
  await ask('Was steht im Mietvertrag?')
  const card = questionCard('Was steht im Mietvertrag?')
  expect(
    await card.findByText(
      'In deinen Briefen habe ich dazu nichts gefunden. Es wurde nichts an die KI geschickt.',
    ),
  ).toBeVisible()
  expect(card.queryByText(/nicht einbezogen/u)).toBeNull()
  expect(card.queryByText(/^Kosten dieser Frage/u)).toBeNull()
})

it.each([
  [
    1,
    '1 passender Brief wurde nicht einbezogen, weil er privat ist oder von diesem Anbieter noch nicht ausgewertet wurde.',
  ],
  [
    3,
    '3 passende Briefe wurden nicht einbezogen, weil sie privat sind oder von diesem Anbieter noch nicht ausgewertet wurden.',
  ],
])(
  'names %i matching letter(s) that could not be sent when nothing went to the AI',
  async (excludedMatches, text) => {
    renderPage(respond({ result: 'no-matches', excludedMatches }))
    await ask('Was steht im Mietvertrag?')
    const card = questionCard('Was steht im Mietvertrag?')
    expect(
      await card.findByText(
        'In deinen Briefen habe ich dazu nichts gefunden, das an die KI gehen darf. Es wurde nichts an die KI geschickt.',
      ),
    ).toBeVisible()
    expect(card.getByText(text)).toBeVisible()
  },
)

describe('errors', () => {
  it.each([
    [
      409,
      'question-ai-key-missing',
      'Für Fragen an deine Briefe fehlt ein KI-Schlüssel. Du kannst ihn in den Einstellungen eintragen.',
      true,
    ],
    [
      409,
      'question-held',
      'Die Analyse ist gerade angehalten (siehe Einstellungen → KI). Solange schickt PostFuchs auch keine Fragen los.',
      true,
    ],
    [
      502,
      'question-provider-auth',
      'Der KI-Anbieter hat den Schlüssel abgelehnt. Bitte prüfe ihn in den Einstellungen.',
      true,
    ],
    [
      502,
      'question-provider-billing',
      'Beim KI-Anbieter ist das Guthaben aufgebraucht oder eine Ausgabengrenze erreicht.',
      false,
    ],
    [
      503,
      'question-provider-busy',
      'Der KI-Anbieter ist gerade ausgelastet. Bitte versuch es in einigen Minuten noch einmal.',
      false,
    ],
    [
      503,
      'question-provider-unreachable',
      'Der KI-Anbieter ist gerade nicht erreichbar oder hat nicht rechtzeitig geantwortet. Bitte versuch es später noch einmal.',
      false,
    ],
    [
      502,
      'question-provider-refused',
      'Der KI-Anbieter hat die Frage abgelehnt.',
      false,
    ],
    [
      502,
      'question-model-unavailable',
      'Das eingestellte Modell ist beim KI-Anbieter nicht verfügbar. Bitte prüfe den Modellnamen in den Einstellungen.',
      true,
    ],
    [
      502,
      'question-provider-failed',
      'Der KI-Anbieter hat keine brauchbare Antwort geliefert. Bitte versuch es noch einmal.',
      false,
    ],
    [
      429,
      'rate-limited',
      'Zu viele Versuche. Bitte warte einige Minuten und versuche es dann erneut.',
      false,
    ],
    [400, 'invalid-input', 'Bitte überprüfe deine Eingaben.', false],
  ])('shows %i %s with its text', async (status, code, text, settingsLink) => {
    renderPage(respond({ code, message: 'Server-Satz' }, status))
    await ask('Wann kommt die Abrechnung?')
    const card = questionCard('Wann kommt die Abrechnung?')
    expect(await card.findByRole('alert')).toHaveTextContent(text)
    if (settingsLink)
      expect(
        card.getByRole('link', { name: 'Zu den KI-Einstellungen' }),
      ).toHaveAttribute('href', '/einstellungen/ki')
    else
      expect(
        card.queryByRole('link', { name: 'Zu den KI-Einstellungen' }),
      ).toBeNull()
    expect(
      card.getByRole('heading', {
        level: 2,
        name: 'Deine Frage: Wann kommt die Abrechnung?',
      }),
    ).toHaveFocus()
    // The question stays in the field after an error.
    expect(
      screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    ).toHaveValue('Wann kommt die Abrechnung?')
  })

  it('says so when offline and sends nothing', async () => {
    const fetchMock = respond(answer)
    renderPage(fetchMock)
    onlineManager.setOnline(false)
    await ask('Wann kommt die Abrechnung?')
    expect(
      await questionCard('Wann kommt die Abrechnung?').findByRole('alert'),
    ).toHaveTextContent(
      'Keine Verbindung. Es wurde nichts gespeichert. Versuch es noch einmal, wenn du wieder online bist.',
    )
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('asks the same question again with “Noch einmal versuchen”', async () => {
    let calls = 0
    const fetchMock = vi.fn<typeof fetch>(async () =>
      ++calls === 1
        ? Response.json({ code: 'question-provider-busy' }, { status: 503 })
        : Response.json(answer),
    )
    renderPage(fetchMock)
    const user = await ask('Wann kommt die Abrechnung?')
    const card = questionCard('Wann kommt die Abrechnung?')
    await card.findByRole('alert')
    await user.clear(
      screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    )
    await user.click(
      card.getByRole('button', { name: 'Noch einmal versuchen' }),
    )
    expect(
      await screen.findByText(
        'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
      ),
    ).toBeVisible()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(fetchMock.mock.calls[1]![1]!.body).toBe(
      '{"question":"Wann kommt die Abrechnung?"}',
    )
    // The failed attempt is replaced, not kept beside the answer.
    expect(screen.queryByRole('alert')).toBeNull()
    expect(
      screen.getAllByRole('region', {
        name: 'Deine Frage: Wann kommt die Abrechnung?',
      }),
    ).toHaveLength(1)
  })
})

it('fills the field with an example question without sending it', async () => {
  const fetchMock = respond(answer)
  renderPage(fetchMock)
  const user = userEvent.setup()
  const examples = within(
    screen.getByRole('list', { name: 'Oder probiere eine dieser Fragen:' }),
  )
  expect(examples.getAllByRole('button')).toHaveLength(3)
  await user.click(
    examples.getByRole('button', {
      name: 'Bis wann kann ich den Handyvertrag kündigen?',
    }),
  )
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  expect(field).toHaveValue('Bis wann kann ich den Handyvertrag kündigen?')
  expect(field).toHaveFocus()
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(fetchMock).not.toHaveBeenCalled()
  expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
})

it('does not send an empty question', async () => {
  const fetchMock = respond(answer)
  renderPage(fetchMock)
  const user = userEvent.setup()
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  await user.click(screen.getByRole('button', { name: 'Fragen' }))
  await user.type(field, '   {Enter}')
  expect(fetchMock).not.toHaveBeenCalled()
  expect(field).toHaveFocus()
})

it('sends with the Enter key', async () => {
  const fetchMock = respond(answer)
  renderPage(fetchMock)
  await userEvent
    .setup()
    .type(
      screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
      'Wann muss ich zahlen?{Enter}',
    )
  expect(
    await screen.findByText(
      'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
    ),
  ).toBeVisible()
  expect(fetchMock).toHaveBeenCalledTimes(1)
})

it('locks the button while a question runs and cancels it', async () => {
  let signal: AbortSignal | undefined
  const fetchMock = vi.fn<typeof fetch>(
    (_, init) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init?.signal ?? undefined
        signal?.addEventListener('abort', () =>
          reject(new DOMException('Abgebrochen', 'AbortError')),
        )
      }),
  )
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  const card = questionCard('Wann kommt die Abrechnung?')
  expect(card.getByRole('status')).toHaveTextContent(
    'Ich suche in deinen Briefen und frage die KI …',
  )
  const button = screen.getByRole('button', { name: 'Fragen' })
  expect(button).toBeDisabled()
  expect(button).toHaveAttribute('aria-busy', 'true')

  // A second Enter while it runs sends nothing more.
  await user.type(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    '{Enter}',
  )
  expect(fetchMock).toHaveBeenCalledTimes(1)

  await user.click(card.getByRole('button', { name: 'Abbrechen' }))
  expect(signal?.aborted).toBe(true)
  await waitFor(() =>
    expect(
      screen.queryByRole('region', {
        name: 'Deine Frage: Wann kommt die Abrechnung?',
      }),
    ).toBeNull(),
  )
  expect(screen.getByRole('button', { name: 'Fragen' })).toBeEnabled()
  expect(screen.queryByRole('alert')).toBeNull()
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveValue('Wann kommt die Abrechnung?')
})

it('shows markup and Markdown in an answer as plain text, line breaks kept', async () => {
  const text = '<b>fett</b> und **Stern**\n<img src=x onerror=alert(1)>\nEnde'
  renderPage(respond({ ...answer, answer: text }))
  await ask('Was steht da?')
  const card = questionCard('Was steht da?')
  const shown = await card.findByText(
    (_, element) => element?.tagName === 'P' && element.textContent === text,
  )
  expect(shown).toBeVisible()
  expect(shown.querySelector('b, img, strong')).toBeNull()
  expect(document.querySelector('img')).toBeNull()
  expect(shown).toHaveClass('whitespace-pre-wrap')
})

it('keeps nothing once the page is left and opened again', async () => {
  const client = renderPage(respond(answer))
  const user = await ask('Wann muss ich die Stromrechnung bezahlen?')
  await screen.findByText(
    'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
  )
  await user.click(screen.getByRole('link', { name: 'Woanders hin' }))
  await user.click(screen.getByRole('link', { name: 'Zurück zu den Fragen' }))
  expect(
    screen.getByRole('heading', { level: 1, name: 'Fragen an deine Briefe' }),
  ).toBeVisible()
  expect(screen.queryByText(/Stadtwerke Musterstadt/u)).toBeNull()
  expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
  expect(client.getMutationCache().getAll()).toEqual([])
  const stored = JSON.stringify({ ...localStorage, ...sessionStorage })
  expect(stored).not.toContain('Stromrechnung')
  expect(stored).not.toContain('Musterstadt')
})

it('keeps nothing after signing out', async () => {
  vi.spyOn(browserPage, 'reload').mockImplementation(() => undefined)
  const client = renderPage(respond(answer))
  await ask('Wann muss ich die Stromrechnung bezahlen?')
  await screen.findByText(
    'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
  )
  endPage(client)
  expect(await screen.findByText('Anmeldeseite')).toBeVisible()
  expect(screen.queryByText(/Stadtwerke Musterstadt/u)).toBeNull()
  expect(client.getMutationCache().getAll()).toEqual([])
})

it('cancels a running question when the page is left', async () => {
  let signal: AbortSignal | undefined
  const fetchMock = vi.fn<typeof fetch>(
    (_, init) =>
      new Promise<Response>((_resolve, reject) => {
        signal = init?.signal ?? undefined
        signal?.addEventListener('abort', () =>
          reject(new DOMException('Abgebrochen', 'AbortError')),
        )
      }),
  )
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  await user.click(screen.getByRole('link', { name: 'Woanders hin' }))
  expect(signal?.aborted).toBe(true)
})
