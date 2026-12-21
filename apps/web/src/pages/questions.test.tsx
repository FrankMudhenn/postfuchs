import '@testing-library/jest-dom/vitest'
import type { SessionResponse } from '@postfuchs/shared'
import {
  onlineManager,
  QueryClient,
  QueryClientProvider,
  useQuery,
} from '@tanstack/react-query'
import { act, cleanup, render, screen, within } from '@testing-library/react'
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
const kontoauszug = {
  documentId: 31,
  subject: 'Kontoauszug November',
  senderName: 'Musterbank',
  letterDate: '2026-11-30',
}

const search = {
  criteria: true,
  fallback: null,
  words: [],
  senderHint: null,
  period: null,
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
  privateMatches: [],
  privateLettersExist: false,
  saved: true,
  historyId: 4,
  search,
}

function noMatches(excludedMatches: number) {
  return {
    result: 'no-matches',
    excludedMatches,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    cost: { currency: 'USD', microUsd: 19000 },
    privateMatches: [],
    privateLettersExist: false,
    saved: true,
    historyId: 6,
    search,
  }
}

const payment = {
  paymentId: 88,
  letter: {
    documentId: 12,
    subject: 'Abschlag Dezember',
    senderName: 'Stadtwerke Musterstadt',
    letterDate: '2026-11-20',
  },
  recipient: 'Stadtwerke Musterstadt',
  amountCents: 3700,
  currency: 'EUR',
  status: 'bezahlt',
  date: '2026-12-01',
  dateKind: 'paid',
}

const sumFields = {
  result: 'sum',
  status: 'paid',
  senderHint: 'Stadtwerke',
  senders: [{ senderId: 3, name: 'Stadtwerke Musterstadt' }],
  recipientMatched: false,
  period: { from: '2026-01-01', to: '2026-12-31' },
  totals: [
    { currency: 'EUR', amountCents: 44400, count: 12 },
    { currency: 'CHF', amountCents: 12050, count: 1 },
  ],
  paymentCount: 13,
  payments: [
    payment,
    {
      paymentId: 90,
      letter: {
        documentId: 15,
        subject: null,
        senderName: 'Wasserwerk Beispielhausen',
        letterDate: null,
      },
      recipient: 'Wasserwerk Beispielhausen',
      amountCents: 12050,
      currency: 'CHF',
      status: 'offen',
      date: '2026-12-30',
      dateKind: 'due',
    },
    {
      ...payment,
      paymentId: 91,
      letter: { ...payment.letter, documentId: 16, subject: 'Abschlag Juni' },
      date: '2026-06-03',
      dateKind: 'letter',
    },
  ],
  morePayments: 10,
  privatePaymentsExcluded: 1,
  legacyPaymentsExcluded: 2,
  basis: 'sender',
  words: [],
  unclear: [],
  paidTotals: [],
  openTotals: [],
  transfersWithoutLetterNotCounted: 0,
  transfersWithDifferentAmount: 0,
}

const sum = {
  ...sumFields,
  provider: 'anthropic',
  model: 'claude-opus-5-5',
  cost: { currency: 'USD', microUsd: 21000 },
  privateLettersExist: true,
  saved: true,
  historyId: 5,
  search: {
    criteria: true,
    fallback: null,
    words: [],
    senderHint: 'Stadtwerke',
    period: { from: '2026-01-01', to: '2026-12-31' },
  },
}

function historyEntry(id: number, question: string, outcome: unknown) {
  return {
    id,
    askedAt: '2026-12-01T09:30:00.000Z',
    question,
    provider: 'anthropic',
    model: 'claude-opus-5-5',
    cost: { currency: 'USD', microUsd: 21300 },
    privateMatchCount: 0,
    hiddenLetters: 0,
    outcome,
  }
}

const emptyHistory = { entries: [], hasMore: false }

type Reply = unknown | Response | (() => Response | Promise<Response>)

/**
 * The server, as far as the page talks to it: POST /api/questions answers
 * with `ask`, the history routes with `history`, `deleteOne`, `deleteAll`.
 * Every request is logged as "METHOD url".
 */
function fakeServer({
  ask = answer,
  askStatus = 200,
  history = () => emptyHistory,
  deleteOne = () => Response.json({ deleted: 1 }),
  deleteAll = () => Response.json({ deleted: 3 }),
}: {
  ask?: Reply
  askStatus?: number
  history?: (url: string) => unknown
  deleteOne?: (url: string) => Response | Promise<Response>
  deleteAll?: () => Response | Promise<Response>
} = {}) {
  const log: string[] = []
  const fetchMock = vi.fn<typeof fetch>(async (input, init) => {
    const url = String(input)
    const method = init?.method ?? 'GET'
    log.push(`${method} ${url}`)
    if (url.startsWith('/api/questions/history')) {
      if (method === 'GET') return Response.json(history(url))
      if (url === '/api/questions/history') return deleteAll()
      return deleteOne(url)
    }
    if (typeof ask === 'function')
      return (ask as () => Response | Promise<Response>)()
    return Response.json(ask, { status: askStatus })
  })
  return { fetchMock, log }
}

function respond(body: unknown, status = 200) {
  return fakeServer({ ask: body, askStatus: status }).fetchMock
}

/** The questions sent, as request bodies. */
function questionsSent(fetchMock: ReturnType<typeof respond>) {
  return fetchMock.mock.calls
    .filter(
      ([url, init]) => url === '/api/questions' && init?.method === 'POST',
    )
    .map(([, init]) => init!.body)
}

function Shell() {
  const { data } = useQuery<SessionResponse>({
    queryKey: sessionKey,
    enabled: false,
  })
  return (
    <Routes>
      <Route
        path="/anmelden"
        element={
          <>
            <p>Anmeldeseite</p>
            <Link to="/fragen">Wieder zu den Fragen</Link>
          </>
        }
      />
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

async function ask(text: string) {
  const user = userEvent.setup()
  await user.type(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    text,
  )
  await user.click(screen.getByRole('button', { name: 'Fragen' }))
  return user
}

const costHint =
  'Die Frage kann trotzdem etwas gekostet haben. Das steht dann in der Kostenübersicht.'

// The live region repeats the answer for screen readers.
const liveRegion = 'script, style, [aria-live]'

async function findCard(question: string) {
  return within(
    await screen.findByRole('region', { name: `Deine Frage: ${question}` }),
  )
}

function questionCard(question: string) {
  return within(
    screen.getByRole('region', { name: `Deine Frage: ${question}` }),
  )
}

/** Waits until the (empty or loaded) history has arrived. */
async function historyLoaded() {
  expect(
    await screen.findByRole('heading', { level: 2, name: 'Verlauf' }),
  ).toBeVisible()
  await vi.waitFor(() =>
    expect(screen.queryByText('Der Verlauf wird geladen …')).toBeNull(),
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

it('shows the introduction in two steps, the hints and the headings', async () => {
  const { fetchMock, log } = fakeServer()
  renderPage(fetchMock)
  expect(
    screen.getByRole('heading', { level: 1, name: 'Fragen an deine Briefe' }),
  ).toBeVisible()
  const steps = within(
    screen.getByRole('list', {
      name: 'PostFuchs beantwortet deine Frage in zwei Schritten:',
    }),
  ).getAllByRole('listitem')
  expect(steps.map((step) => step.textContent)).toEqual([
    'Zuerst geht nur deine Frage an die KI, zusammen mit dem heutigen Datum. Sie schlägt Suchwörter und einen Zeitraum vor.',
    'Damit sucht PostFuchs bei dir zu Hause. Dann gehen Ausschnitte aus passenden Briefen an die KI, die sie schon ausgewertet hat. Private Briefe und deine Notizen bleiben draußen.',
  ])
  expect(
    screen.getByText(
      'Erkennt die KI im ersten Schritt eine Frage nach einer Summe, rechnet PostFuchs selbst. Dann geht kein Brief und keine Zahlung an die KI. Erkennt sie sie nicht, beantwortet PostFuchs die Frage wie jede andere aus Briefausschnitten – die KI rechnet dabei keine Summe und sagt das. An jeder Antwort steht, was an die KI ging.',
    ),
  ).toBeVisible()
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  expect(field).toHaveAccessibleDescription(
    'Deine Frage geht immer an die KI – auch wenn PostFuchs danach nichts findet. Schreib nichts hinein, was die KI nicht wissen soll. Fragen und Antworten kommen in deinen Verlauf. Er bleibt bei dir zu Hause. 0 von 500 Zeichen',
  )
  expect(field).toHaveAttribute('maxLength', '500')
  await historyLoaded()
  expect(
    screen.getByText(
      'Der Verlauf liegt nur bei dir zu Hause und geht nie an die KI. Jedes Konto sieht nur den eigenen, höchstens 200 Einträge. Wird ein Brief endgültig gelöscht oder privat, verschwinden die Einträge dazu.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'Der Verlauf ist leer. Beantwortete Fragen erscheinen hier.',
    ),
  ).toBeVisible()
  // Nothing to delete yet.
  expect(
    screen.queryByRole('button', { name: 'Ganzen Verlauf löschen' }),
  ).toBeNull()
  expect(log).toEqual(['GET /api/questions/history?limit=20'])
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
  expect(questionsSent(fetchMock)).toEqual([
    '{"question":"Wann muss ich die Stromrechnung bezahlen?"}',
  ])

  const sources = within(
    card.getByRole('heading', { level: 4, name: 'Aus diesen Briefen' })
      .parentElement!,
  )
  const link = sources.getByRole('link', {
    name: 'Jahresabrechnung Strom 2026 (öffnet in einem neuen Tab)',
  })
  expect(link).toHaveAttribute('href', '/ablage/12')
  // A new tab keeps this page and its answer.
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  expect(sources.getByText('Stadtwerke Musterstadt')).toBeVisible()
  expect(sources.getByText('20.11.2026')).toBeVisible()
  expect(sources.queryByText('Abschlagsplan')).toBeNull()

  expect(
    card.getByText(
      '2 weitere passende Briefe wurden nicht einbezogen, weil sie privat sind oder von diesem Anbieter noch nicht ausgewertet wurden.',
    ),
  ).toBeVisible()
  expect(card.getByText(/^Kosten dieser Frage: 0,02\s\$$/u)).toBeVisible()
  // No private letters in the household: no hint about them.
  expect(card.queryByText(/Private Briefe/u)).toBeNull()
  // Saved: it can be deleted from the history; the name tells which.
  expect(
    card.getByRole('button', {
      name: 'Aus dem Verlauf löschen: Wann muss ich die Stromrechnung bezahlen?',
    }),
  ).toHaveTextContent(/^Aus dem Verlauf löschen$/u)
  expect(card.queryByText(/nicht im Verlauf gespeichert/u)).toBeNull()

  // The answer takes the focus; the field is empty for the next question.
  expect(
    card.getByRole('heading', {
      level: 3,
      name: 'Deine Frage: Wann muss ich die Stromrechnung bezahlen?',
    }),
  ).toHaveFocus()
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveValue('')

  const used = card.getByText('An die KI gegangen: 2 Briefe')
  expect(used.closest('details')).not.toHaveAttribute('open')
  await userEvent.setup().click(used)
  expect(
    card.getByText(
      'An die KI gingen Betreff, Zusammenfassung und Textausschnitte dieser Briefe. Absender und Datum nur so, wie sie im Brief stehen – nicht deine eigenen Änderungen.',
    ),
  ).toBeVisible()
  expect(
    card.getByRole('link', {
      name: 'Abschlagsplan (öffnet in einem neuen Tab)',
    }),
  ).toHaveAttribute('href', '/ablage/7')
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

it('says that nothing was found and that only the question went to the AI, with its cost', async () => {
  renderPage(respond(noMatches(0)))
  await ask('Was steht im Mietvertrag?')
  const card = questionCard('Was steht im Mietvertrag?')
  expect(
    await card.findByText(
      'In deinen Briefen habe ich dazu nichts gefunden. An die KI ging nur deine Frage, kein Brief.',
    ),
  ).toBeVisible()
  expect(card.queryByText(/nicht einbezogen/u)).toBeNull()
  expect(card.queryByText(/Es wurde nichts an die KI/u)).toBeNull()
  expect(card.getByText(/^Kosten dieser Frage: 0,02\s\$$/u)).toBeVisible()
  expect(
    card.getByText('Anbieter: Anthropic (Claude), Modell: claude-opus-5-5'),
  ).toBeVisible()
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
  'names %i matching letter(s) that could not be sent when no letter went to the AI',
  async (excludedMatches, text) => {
    renderPage(respond(noMatches(excludedMatches)))
    await ask('Was steht im Mietvertrag?')
    const card = questionCard('Was steht im Mietvertrag?')
    expect(
      await card.findByText(
        'In deinen Briefen habe ich dazu nichts gefunden, das an die KI gehen darf. An die KI ging nur deine Frage, kein Brief.',
      ),
    ).toBeVisible()
    expect(card.getByText(text)).toBeVisible()
  },
)

describe('private letters', () => {
  it.each([
    ['an answer', { ...answer, privateLettersExist: true }],
    ['no matches', { ...noMatches(0), privateLettersExist: true }],
  ])('says under %s that private letters are not included', async (_, body) => {
    renderPage(respond(body))
    await ask('Was steht im Mietvertrag?')
    const card = questionCard('Was steht im Mietvertrag?')
    expect(
      await card.findByText('Private Briefe sind hier nicht berücksichtigt.'),
    ).toBeVisible()
  })

  it('lists private matches apart, with links in a new tab', async () => {
    renderPage(
      respond({
        ...noMatches(1),
        privateMatches: [kontoauszug],
        privateLettersExist: true,
      }),
    )
    await ask('Wie hoch ist mein Kontostand?')
    const card = questionCard('Wie hoch ist mein Kontostand?')
    const heading = await card.findByRole('heading', {
      level: 4,
      name: 'In privaten Briefen gefunden – nicht an die KI gegangen',
    })
    const list = within(heading.parentElement!)
    const link = list.getByRole('link', {
      name: 'Kontoauszug November (öffnet in einem neuen Tab)',
    })
    expect(link).toHaveAttribute('href', '/ablage/31')
    expect(link).toHaveAttribute('target', '_blank')
    expect(list.getByText('Musterbank')).toBeVisible()
    expect(list.getByText('30.11.2026')).toBeVisible()
  })

  it('has no list of private matches when there are none', async () => {
    renderPage(respond({ ...answer, privateLettersExist: true }))
    await ask('Was steht da?')
    const card = questionCard('Was steht da?')
    await card.findByText('Private Briefe sind hier nicht berücksichtigt.')
    expect(
      card.queryByRole('heading', { name: /In privaten Briefen/u }),
    ).toBeNull()
  })
})

describe('how it searched', () => {
  it('names a period that was used without opening anything, and the details on request', async () => {
    renderPage(
      respond({
        ...answer,
        search: {
          criteria: true,
          fallback: null,
          words: ['<b>abschlag</b>', '**wasser**'],
          senderHint: '<i>Stadtwerke</i>',
          period: { from: '2026-01-01', to: '2026-06-30' },
        },
      }),
    )
    await ask('Wie hoch war der Abschlag?')
    const card = questionCard('Wie hoch war der Abschlag?')
    expect(
      await card.findByText(
        'Gesucht wurde nur im Zeitraum 01.01.2026 bis 30.06.2026. Briefe außerhalb davon sind nicht dabei.',
      ),
    ).toBeVisible()
    const summary = card.getByText('So wurde gesucht')
    expect(summary.closest('details')).not.toHaveAttribute('open')
    await userEvent.setup().click(summary)
    // Free text from the provider: shown as it is, never as markup.
    expect(
      card.getByText(
        'Suchwörter der KI, zusätzlich zu den Wörtern deiner Frage: <b>abschlag</b>, **wasser**',
      ),
    ).toBeVisible()
    expect(card.getByText('Absender-Hinweis: <i>Stadtwerke</i>')).toBeVisible()
    expect(card.getByText('Zeitraum: 01.01.2026 bis 30.06.2026')).toBeVisible()
    expect(
      screen
        .getByRole('region', {
          name: 'Deine Frage: Wie hoch war der Abschlag?',
        })
        .querySelector('b, i, strong'),
    ).toBeNull()
    expect(card.queryByText(/keine Suchvorschläge/u)).toBeNull()
  })

  it.each([
    [{ from: '2026-03-01', to: null }, 'ab 01.03.2026'],
    [{ from: null, to: '2026-03-31' }, 'bis 31.03.2026'],
  ])('names a period open at one end: %o', async (period, text) => {
    renderPage(respond({ ...answer, search: { ...search, period } }))
    await ask('Was kam im Frühjahr?')
    expect(
      await questionCard('Was kam im Frühjahr?').findByText(
        `Gesucht wurde nur im Zeitraum ${text}. Briefe außerhalb davon sind nicht dabei.`,
      ),
    ).toBeVisible()
  })

  it('says when only the words of the question were searched', async () => {
    renderPage(
      respond({
        ...noMatches(0),
        search: { ...search, criteria: false, fallback: 'error' },
      }),
    )
    await ask('Was steht im Mietvertrag?')
    const card = questionCard('Was steht im Mietvertrag?')
    await userEvent.setup().click(await card.findByText('So wurde gesucht'))
    expect(
      card.getByText(
        'Die Anfrage nach Suchwörtern bei der KI ist gescheitert. PostFuchs hat deshalb nur mit den Wörtern deiner Frage gesucht.',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        'Keine zusätzlichen Suchwörter – nur die Wörter deiner Frage.',
      ),
    ).toBeVisible()
    expect(card.getByText('Zeitraum: keiner, alle Briefe')).toBeVisible()
    expect(card.getByText('Absender-Hinweis: keiner')).toBeVisible()
    expect(card.queryByText(/^Gesucht wurde nur im Zeitraum/u)).toBeNull()
  })
})

describe('sums', () => {
  it('shows the sum the server worked out, per currency, with its payments and notes', async () => {
    renderPage(respond(sum))
    await ask('Wie viel habe ich 2026 an die Stadtwerke bezahlt?')
    const card = questionCard(
      'Wie viel habe ich 2026 an die Stadtwerke bezahlt?',
    )
    const box = within(
      await card.findByRole('region', { name: 'Vom Server berechnet' }),
    )
    expect(
      box.getByText(
        'Gerechnet hat PostFuchs bei dir zu Hause, nicht die KI. Es zählt nur, was in PostFuchs als Zahlung gespeichert ist. An die KI ging nur deine Frage, kein Brief und keine Zahlung.',
      ),
    ).toBeVisible()
    expect(box.getByText('Summe der bezahlten Zahlungen')).toBeVisible()
    expect(box.getByText(/^444,00\s€$/u)).toBeVisible()
    expect(box.getByText('aus 12 Zahlungen')).toBeVisible()
    expect(box.getAllByText(/^120,50\sCHF$/u)).toHaveLength(2)
    expect(box.getByText('aus 1 Zahlung')).toBeVisible()
    expect(box.getByText('13 Zahlungen insgesamt')).toBeVisible()
    expect(box.getByText('Zeitraum: 01.01.2026 bis 31.12.2026')).toBeVisible()
    expect(box.getByText('Absender: Stadtwerke Musterstadt')).toBeVisible()
    expect(box.queryByText(/Mehrere Absender/u)).toBeNull()

    const payments = within(
      box.getByRole('list', { name: 'Zahlungen in der Summe' }),
    ).getAllByRole('listitem')
    expect(payments.map((item) => item.textContent)).toEqual([
      'Stadtwerke Musterstadt37,00\u00a0€bezahlt am 01.12.2026Abschlag Dezember (öffnet in einem neuen Tab)',
      'Wasserwerk Beispielhausen120,50\u00a0CHFoffen · fällig am 30.12.2026Ohne Betreff (öffnet in einem neuen Tab)',
      'Stadtwerke Musterstadt37,00\u00a0€Brief vom 03.06.2026 (Briefdatum, sonst Eingangstag)Abschlag Juni (öffnet in einem neuen Tab)',
    ])
    const link = within(payments[0]!).getByRole('link')
    expect(link).toHaveAttribute('href', '/ablage/12')
    expect(link).toHaveAttribute('target', '_blank')
    expect(box.getByText('und 10 weitere')).toBeVisible()
    expect(
      box.getByText(
        '1 passende Zahlung aus einem privaten Brief ist nicht dabei.',
      ),
    ).toBeVisible()
    expect(
      box.getByText(
        '2 passende Zahlungen aus dem Altbestand sind nicht gezählt, weil sie als erledigt gelten.',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        'Private Briefe und ihre Zahlungen sind hier nicht berücksichtigt.',
      ),
    ).toBeVisible()
    expect(card.getByText(/^Kosten dieser Frage: 0,02\s\$$/u)).toBeVisible()
    expect(
      card.getByText('Anbieter: Anthropic (Claude), Modell: claude-opus-5-5'),
    ).toBeVisible()
    // The sum's own period is shown in the box, not again as a search note.
    expect(card.queryByText(/^Gesucht wurde nur im Zeitraum/u)).toBeNull()
    expect(
      screen.getByText(/^Vom Server berechnet: 444,00\s€, 120,50\sCHF$/u, {
        selector: '[aria-live="polite"]',
      }),
    ).toBeInTheDocument()
  })

  it('uses the singular and plural of the notes the other way round', async () => {
    renderPage(
      respond({
        ...sum,
        status: 'paid',
        totals: [{ currency: 'EUR', amountCents: 3700, count: 1 }],
        paymentCount: 1,
        payments: [payment],
        morePayments: 1,
        privatePaymentsExcluded: 3,
        legacyPaymentsExcluded: 1,
        privateLettersExist: false,
      }),
    )
    await ask('Was habe ich bezahlt?')
    const card = questionCard('Was habe ich bezahlt?')
    expect(await card.findByText('Summe der bezahlten Zahlungen')).toBeVisible()
    expect(card.getByText('1 Zahlung insgesamt')).toBeVisible()
    expect(card.getByText('und 1 weitere')).toBeVisible()
    expect(
      card.getByText(
        '3 passende Zahlungen aus privaten Briefen sind nicht dabei.',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        '1 passende Zahlung aus dem Altbestand ist nicht gezählt, weil sie als erledigt gilt.',
      ),
    ).toBeVisible()
    expect(card.queryByText(/sind hier nicht berücksichtigt/u)).toBeNull()
  })

  it('says honestly when no sender matched, without amounts, and shows the hint as text', async () => {
    renderPage(
      respond({
        ...sum,
        status: 'open',
        senderHint: '<b>Stadt</b>werke',
        senders: [],
        recipientMatched: false,
        period: null,
        totals: [],
        paymentCount: 0,
        payments: [],
        morePayments: 0,
        privatePaymentsExcluded: 0,
        legacyPaymentsExcluded: 0,
      }),
    )
    await ask('Was ist bei den Stadtwerken offen?')
    const card = questionCard('Was ist bei den Stadtwerken offen?')
    expect(
      await card.findByText(
        'Zu „<b>Stadt</b>werke“ passt kein Absender aus deinem Absender-Verzeichnis und kein Empfänger einer Zahlung in dieser Auswahl.',
      ),
    ).toBeVisible()
    expect(card.getByText('Summe der offenen Zahlungen')).toBeVisible()
    expect(
      card.getByText(
        'Keine gespeicherte Zahlung passt zu dieser Auswahl: zu „<b>Stadt</b>werke“, nur offene.',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        'Gerechnet wurde nach dem Absender „<b>Stadt</b>werke“ (Name, andere Schreibweisen oder Empfänger der Zahlung).',
      ),
    ).toBeVisible()
    expect(card.getByText('0 Zahlungen insgesamt')).toBeVisible()
    expect(card.getByText('Zeitraum: ohne Einschränkung')).toBeVisible()
    expect(
      card.queryByRole('list', { name: 'Zahlungen in der Summe' }),
    ).toBeNull()
    expect(
      screen
        .getByRole('region', {
          name: 'Deine Frage: Was ist bei den Stadtwerken offen?',
        })
        .querySelector('b'),
    ).toBeNull()
  })

  it('names several senders and a match by recipient as plain text', async () => {
    renderPage(
      respond({
        ...sum,
        senderHint: 'Werke',
        senders: [
          { senderId: 3, name: '<b>Stadtwerke</b> Musterstadt' },
          { senderId: 4, name: 'Wasserwerk **Beispielhausen**' },
        ],
        recipientMatched: true,
      }),
    )
    await ask('Was ging an die Werke?')
    const card = questionCard('Was ging an die Werke?')
    expect(
      await card.findByText(
        'Absender: <b>Stadtwerke</b> Musterstadt, Wasserwerk **Beispielhausen**',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        'Mehrere Absender passen zu „Werke“. Alle sind einbezogen.',
      ),
    ).toBeVisible()
    expect(
      card.getByText(
        'Auch Zahlungen, deren Empfänger zu „Werke“ passt, sind einbezogen.',
      ),
    ).toBeVisible()
    expect(
      screen
        .getByRole('region', { name: 'Deine Frage: Was ging an die Werke?' })
        .querySelector('b, strong'),
    ).toBeNull()
  })

  it('says “Absender: alle” without a sender hint', async () => {
    renderPage(respond({ ...sum, senderHint: null, senders: [] }))
    await ask('Was habe ich 2026 bezahlt?')
    expect(
      await questionCard('Was habe ich 2026 bezahlt?').findByText(
        'Absender: alle',
      ),
    ).toBeVisible()
  })
})

describe('history', () => {
  const older = historyEntry(3, 'Wann kam der Abschlagsplan?', {
    result: 'answer',
    answer: 'Der Abschlagsplan kam im Februar.',
    sources: [abschlag],
    usedLetters: [abschlag],
    excludedMatches: 0,
  })

  it('loads the own history newest first, page by page, in the same cards', async () => {
    const { fetchMock, log } = fakeServer({
      history: (url) =>
        url.includes('before=')
          ? { entries: [older], hasMore: false }
          : {
              entries: [
                {
                  ...historyEntry(
                    9,
                    'Was habe ich an die Stadtwerke bezahlt?',
                    sumFields,
                  ),
                  hiddenLetters: 2,
                },
                {
                  ...historyEntry(7, 'Was steht im Mietvertrag?', {
                    result: 'no-matches',
                    excludedMatches: 0,
                  }),
                  privateMatchCount: 2,
                },
              ],
              hasMore: true,
            },
    })
    renderPage(fetchMock)
    const user = userEvent.setup()
    await screen.findAllByRole('region', { name: /^Deine Frage/u })
    expect(
      screen
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'Deine Frage: Was habe ich an die Stadtwerke bezahlt?',
      'Deine Frage: Was steht im Mietvertrag?',
    ])
    const sumCard = questionCard('Was habe ich an die Stadtwerke bezahlt?')
    expect(sumCard.getByText('Gefragt am 01.12.2026')).toBeVisible()
    expect(sumCard.getByText(/^444,00\s€$/u)).toBeVisible()
    expect(
      sumCard.getByText(
        '2 Briefe aus der Zahlungsliste sind nicht mehr verfügbar (im Papierkorb oder privat). Die Liste ist deshalb kürzer; die Summe stammt vom Zeitpunkt der Frage.',
      ),
    ).toBeVisible()
    expect(sumCard.getByText(/^Kosten dieser Frage: 0,02\s\$$/u)).toBeVisible()
    // The history keeps no search details.
    expect(sumCard.queryByText('So wurde gesucht')).toBeNull()
    const noneCard = questionCard('Was steht im Mietvertrag?')
    expect(
      noneCard.getByText(
        '2 private Briefe passten zur Suche. Sie gingen nicht an die KI.',
      ),
    ).toBeVisible()

    await user.click(screen.getByRole('button', { name: 'Ältere anzeigen' }))
    const answerCard = await findCard('Wann kam der Abschlagsplan?')
    expect(
      await answerCard.findByText('Der Abschlagsplan kam im Februar.'),
    ).toBeVisible()
    expect(
      answerCard.getAllByRole('link', {
        name: 'Abschlagsplan (öffnet in einem neuen Tab)',
      })[0],
    ).toHaveAttribute('href', '/ablage/7')
    expect(screen.queryByRole('button', { name: 'Ältere anzeigen' })).toBeNull()
    expect(log).toEqual([
      'GET /api/questions/history?limit=20',
      'GET /api/questions/history?limit=20&before=7',
    ])
  })

  it('says one letter is no longer available, in the singular', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({
        entries: [{ ...older, hiddenLetters: 1 }],
        hasMore: false,
      }),
    })
    renderPage(fetchMock)
    expect(
      await (
        await findCard('Wann kam der Abschlagsplan?')
      ).findByText(
        '1 Brief ist nicht mehr verfügbar (im Papierkorb oder privat).',
      ),
    ).toBeVisible()
  })

  it('puts a new answer on top and does not show it twice once the history has it', async () => {
    let calls = 0
    const { fetchMock } = fakeServer({
      ask: { ...answer, historyId: 4 },
      history: () =>
        ++calls === 1
          ? { entries: [older], hasMore: false }
          : {
              entries: [
                historyEntry(4, 'Wann muss ich zahlen?', {
                  result: 'answer',
                  answer: answer.answer,
                  sources: [strom],
                  usedLetters: [strom],
                  excludedMatches: 0,
                }),
                older,
              ],
              hasMore: false,
            },
    })
    const client = renderPage(fetchMock)
    await (
      await findCard('Wann kam der Abschlagsplan?')
    ).findByText('Der Abschlagsplan kam im Februar.')
    await ask('Wann muss ich zahlen?')
    await questionCard('Wann muss ich zahlen?').findByText(answer.answer)
    const headings = () =>
      screen
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    expect(headings()).toEqual([
      'Deine Frage: Wann muss ich zahlen?',
      'Deine Frage: Wann kam der Abschlagsplan?',
    ])
    await act(() => client.refetchQueries({ queryKey: ['questions'] }))
    expect(calls).toBe(2)
    expect(headings()).toEqual([
      'Deine Frage: Wann muss ich zahlen?',
      'Deine Frage: Wann kam der Abschlagsplan?',
    ])
  })

  it('deletes one entry at once', async () => {
    const { fetchMock, log } = fakeServer({
      history: () => ({ entries: [older], hasMore: false }),
    })
    renderPage(fetchMock)
    const card = await findCard('Wann kam der Abschlagsplan?')
    await userEvent
      .setup()
      .click(
        await card.findByRole('button', { name: /^Aus dem Verlauf löschen/u }),
      )
    expect(
      screen.queryByRole('region', {
        name: 'Deine Frage: Wann kam der Abschlagsplan?',
      }),
    ).toBeNull()
    expect(
      screen.getByRole('heading', { level: 2, name: 'Verlauf' }),
    ).toHaveFocus()
    expect(
      await screen.findByText('Aus dem Verlauf gelöscht.', {
        selector: '[aria-live="polite"]',
      }),
    ).toBeInTheDocument()
    expect(log).toContain('DELETE /api/questions/history/3')
    expect(fetchMock.mock.calls.at(-1)![1]!.headers).toBeInstanceOf(Headers)
    expect(
      new Headers(fetchMock.mock.calls.at(-1)![1]!.headers).get('x-csrf-token'),
    ).toBe('test-token')
  })

  it('deletes a new answer from the history too', async () => {
    const { fetchMock, log } = fakeServer()
    renderPage(fetchMock)
    await historyLoaded()
    await ask('Wann muss ich zahlen?')
    const card = questionCard('Wann muss ich zahlen?')
    await card.findByText(answer.answer)
    await userEvent
      .setup()
      .click(card.getByRole('button', { name: /^Aus dem Verlauf löschen/u }))
    expect(
      screen.queryByRole('region', {
        name: 'Deine Frage: Wann muss ich zahlen?',
      }),
    ).toBeNull()
    expect(log).toContain('DELETE /api/questions/history/4')
  })

  it('shows the entry again with the error when deleting fails', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({ entries: [older], hasMore: false }),
      deleteOne: () =>
        Response.json({ code: 'internal', message: 'Fehler' }, { status: 500 }),
    })
    renderPage(fetchMock)
    await userEvent.setup().click(
      await (
        await findCard('Wann kam der Abschlagsplan?')
      ).findByRole('button', {
        name: /^Aus dem Verlauf löschen/u,
      }),
    )
    const card = await findCard('Wann kam der Abschlagsplan?')
    expect(await card.findByRole('alert')).toBeVisible()
    expect(card.getByText('Der Abschlagsplan kam im Februar.')).toBeVisible()
  })

  it('leaves an entry out that was already deleted elsewhere', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({ entries: [older], hasMore: false }),
      deleteOne: () =>
        Response.json(
          { code: 'question-history-not-found', message: 'weg' },
          { status: 404 },
        ),
    })
    renderPage(fetchMock)
    await userEvent.setup().click(
      await (
        await findCard('Wann kam der Abschlagsplan?')
      ).findByRole('button', {
        name: /^Aus dem Verlauf löschen/u,
      }),
    )
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('deletes the whole history only after confirming', async () => {
    const { fetchMock, log } = fakeServer({
      history: () => ({ entries: [older], hasMore: false }),
    })
    renderPage(fetchMock)
    const user = userEvent.setup()
    await (
      await findCard('Wann kam der Abschlagsplan?')
    ).findByText('Der Abschlagsplan kam im Februar.')
    await user.click(
      screen.getByRole('button', { name: 'Ganzen Verlauf löschen' }),
    )
    const dialog = within(
      screen.getByRole('dialog', { name: 'Ganzen Verlauf löschen?' }),
    )
    expect(
      dialog.getByText(
        'Alle deine Fragen und Antworten im Verlauf werden gelöscht. Das lässt sich nicht rückgängig machen. Die Kosten in der Kostenübersicht bleiben.',
      ),
    ).toBeVisible()
    await user.click(dialog.getByRole('button', { name: 'Abbrechen' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(log.filter((line) => line.startsWith('DELETE'))).toEqual([])
    expect(
      screen.getByRole('region', {
        name: 'Deine Frage: Wann kam der Abschlagsplan?',
      }),
    ).toBeVisible()

    await user.click(
      screen.getByRole('button', { name: 'Ganzen Verlauf löschen' }),
    )
    await user.click(screen.getByRole('button', { name: 'Alles löschen' }))
    expect(
      await screen.findByText(
        'Der Verlauf ist leer. Beantwortete Fragen erscheinen hier.',
      ),
    ).toBeVisible()
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
    expect(log.filter((line) => line.startsWith('DELETE'))).toEqual([
      'DELETE /api/questions/history',
    ])
  })

  it('keeps the dialog open with the error when deleting everything fails', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({ entries: [older], hasMore: false }),
      deleteAll: () =>
        Response.json({ code: 'internal', message: 'Fehler' }, { status: 500 }),
    })
    renderPage(fetchMock)
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Ganzen Verlauf löschen' }),
    )
    await user.click(screen.getByRole('button', { name: 'Alles löschen' }))
    const dialog = within(screen.getByRole('dialog'))
    expect(await dialog.findByRole('alert')).toBeVisible()
    // The page behind the dialog is hidden from assistive technology.
    expect(
      screen.getByRole('region', {
        name: 'Deine Frage: Wann kam der Abschlagsplan?',
        hidden: true,
      }),
    ).toBeInTheDocument()
  })

  it('says when an answer could not be saved and offers no deleting', async () => {
    renderPage(respond({ ...answer, saved: false, historyId: null }))
    await ask('Wann muss ich zahlen?')
    const card = questionCard('Wann muss ich zahlen?')
    expect(
      await card.findByText(
        'Diese Antwort konnte nicht im Verlauf gespeichert werden.',
      ),
    ).toBeVisible()
    expect(
      card.queryByRole('button', { name: /^Aus dem Verlauf löschen/u }),
    ).toBeNull()
  })

  it('offers to load the history again when it fails', async () => {
    let calls = 0
    const { fetchMock } = fakeServer({
      history: () => {
        if (++calls === 1) throw new TypeError('Netzwerkfehler')
        return { entries: [older], hasMore: false }
      },
    })
    renderPage(fetchMock)
    expect(
      await screen.findByText('Der Verlauf konnte nicht geladen werden.'),
    ).toBeVisible()
    await userEvent
      .setup()
      .click(screen.getByRole('button', { name: 'Erneut laden' }))
    expect(
      await screen.findByText('Der Abschlagsplan kam im Februar.'),
    ).toBeVisible()
  })
})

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
      'Gerade sind zu viele Fragen gestellt worden. Versuch es später noch einmal – das kann bis zu einer Stunde dauern.',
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
        level: 3,
        name: 'Deine Frage: Wann kommt die Abrechnung?',
      }),
    ).toHaveFocus()
    // The question stays in the field after an error.
    expect(
      screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
    ).toHaveValue('Wann kommt die Abrechnung?')
    // A failed question is not in the history: nothing to delete.
    expect(
      card.queryByRole('button', { name: /^Aus dem Verlauf löschen/u }),
    ).toBeNull()
  })

  it.each([
    [409, 'question-ai-key-missing', false],
    [409, 'question-held', false],
    [429, 'rate-limited', false],
    [400, 'invalid-input', false],
    [502, 'question-provider-auth', true],
    [502, 'question-provider-billing', true],
    [503, 'question-provider-busy', true],
    [502, 'question-model-unavailable', true],
    [503, 'question-provider-unreachable', true],
    [502, 'question-provider-refused', true],
    [502, 'question-provider-failed', true],
    [500, undefined, true],
  ])(
    'after %i %s says whether the question may have cost something: %s',
    async (status, code, costly) => {
      renderPage(respond({ code, message: 'Server-Satz' }, status))
      await ask('Wann kommt die Abrechnung?')
      const card = questionCard('Wann kommt die Abrechnung?')
      await card.findByRole('alert')
      expect(card.queryAllByText(costHint)).toHaveLength(costly ? 1 : 0)
    },
  )

  it.each([
    ['an unknown result', { ...answer, result: 'vielleicht' }],
    [
      'a letter ID as text',
      {
        ...answer,
        sources: [{ ...strom, documentId: '12' }],
        usedLetters: [{ ...strom, documentId: '12' }],
      },
    ],
    ['a sum without its payments', { ...sum, payments: undefined }],
  ])(
    'shows an error for an answer with %s, without a link',
    async (_, body) => {
      renderPage(respond(body))
      await ask('Wann kommt die Abrechnung?')
      const card = questionCard('Wann kommt die Abrechnung?')
      expect(await card.findByRole('alert')).toHaveTextContent(
        'Die Anfrage konnte nicht verarbeitet werden.',
      )
      expect(card.queryByRole('link')).toBeNull()
      expect(card.queryByText(/Musterstadt/u)).toBeNull()
      // The server did answer: the provider may have been asked.
      expect(card.getByText(costHint)).toBeVisible()
    },
  )

  it('says so when offline and sends nothing', async () => {
    const fetchMock = respond(answer)
    renderPage(fetchMock)
    await historyLoaded()
    onlineManager.setOnline(false)
    await ask('Wann kommt die Abrechnung?')
    expect(
      await questionCard('Wann kommt die Abrechnung?').findByRole('alert'),
    ).toHaveTextContent('Keine Verbindung. Es wurde nichts gesendet.')
    expect(questionsSent(fetchMock)).toEqual([])
    expect(screen.queryByText(costHint)).toBeNull()
  })

  it('asks the same question again with “Noch einmal versuchen”', async () => {
    let calls = 0
    const { fetchMock } = fakeServer({
      ask: () =>
        ++calls === 1
          ? Response.json({ code: 'question-provider-busy' }, { status: 503 })
          : Response.json(answer),
    })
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
        { ignore: liveRegion },
      ),
    ).toBeVisible()
    expect(questionsSent(fetchMock)).toEqual([
      '{"question":"Wann kommt die Abrechnung?"}',
      '{"question":"Wann kommt die Abrechnung?"}',
    ])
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
  expect(questionsSent(fetchMock)).toEqual([])
  expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
})

it('does not send an empty question', async () => {
  const fetchMock = respond(answer)
  renderPage(fetchMock)
  const user = userEvent.setup()
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  await user.click(screen.getByRole('button', { name: 'Fragen' }))
  await user.type(field, '   {Enter}')
  expect(questionsSent(fetchMock)).toEqual([])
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
      { ignore: liveRegion },
    ),
  ).toBeVisible()
  expect(questionsSent(fetchMock)).toHaveLength(1)
})

it('moves the focus to the answer after sending with the Enter key', async () => {
  renderPage(respond(answer))
  await userEvent
    .setup()
    .type(
      screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
      'Wann muss ich zahlen?{Enter}',
    )
  const card = questionCard('Wann muss ich zahlen?')
  await card.findByText(
    'Die Rechnung der Stadtwerke Musterstadt ist bis zum 15.12.2026 fällig.',
  )
  expect(
    card.getByRole('heading', {
      level: 3,
      name: 'Deine Frage: Wann muss ich zahlen?',
    }),
  ).toHaveFocus()
})

/** A server whose answers to questions the test hands out one by one. */
function heldFetch() {
  const pending: {
    resolve: (response: Response) => void
    signal: AbortSignal | undefined
  }[] = []
  const { fetchMock } = fakeServer({
    ask: () => {
      throw new Error('replaced below')
    },
  })
  const answerHistory = fetchMock.getMockImplementation()!
  fetchMock.mockImplementation((input, init) =>
    String(input).startsWith('/api/questions/history')
      ? answerHistory(input, init)
      : new Promise<Response>((resolve, reject) => {
          const signal = init?.signal ?? undefined
          pending.push({ resolve, signal })
          signal?.addEventListener('abort', () =>
            reject(new DOMException('Abgebrochen', 'AbortError')),
          )
        }),
  )
  return { fetchMock, pending }
}

it('locks the button while a question runs and cancels it', async () => {
  const { fetchMock, pending } = heldFetch()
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
  expect(pending).toHaveLength(1)

  await user.click(card.getByRole('button', { name: 'Abbrechen' }))
  expect(pending[0]!.signal?.aborted).toBe(true)
  // The card stays, says so and that it may have cost something.
  expect(card.getByText('Abgebrochen.', { ignore: liveRegion })).toBeVisible()
  expect(card.getByText(costHint)).toBeVisible()
  expect(card.queryByRole('status')).toBeNull()
  expect(screen.getByRole('button', { name: 'Fragen' })).toBeEnabled()
  expect(screen.queryByRole('alert')).toBeNull()
  // A cancelled question is not in the history.
  expect(
    card.queryByRole('button', { name: /^Aus dem Verlauf löschen/u }),
  ).toBeNull()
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

// Since the history (stage 2) the server keeps finished questions per
// account, so a page opened again shows them from the server; what the
// page itself held is gone, and nothing is in browser storage.
it('shows the history from the server once the page is left and opened again', async () => {
  let saved = false
  const { fetchMock, log } = fakeServer({
    ask: () => {
      saved = true
      return Response.json(answer)
    },
    history: () => ({
      entries: saved
        ? [
            historyEntry(4, 'Wann muss ich die Stromrechnung bezahlen?', {
              result: 'answer',
              answer: answer.answer,
              sources: [strom],
              usedLetters: [strom, abschlag],
              excludedMatches: 2,
            }),
          ]
        : [],
      hasMore: false,
    }),
  })
  const client = renderPage(fetchMock)
  const user = await ask('Wann muss ich die Stromrechnung bezahlen?')
  await screen.findByText(answer.answer, { ignore: liveRegion })
  await user.click(screen.getByRole('link', { name: 'Woanders hin' }))
  // Left: nothing of it stays in the page's memory.
  expect(client.getQueryCache().findAll({ queryKey: ['questions'] })).toEqual(
    [],
  )
  expect(client.getMutationCache().getAll()).toEqual([])
  await user.click(screen.getByRole('link', { name: 'Zurück zu den Fragen' }))
  const card = questionCard('Wann muss ich die Stromrechnung bezahlen?')
  expect(await card.findByText(answer.answer)).toBeVisible()
  expect(card.getByText('Gefragt am 01.12.2026')).toBeVisible()
  expect(log.filter((line) => line.startsWith('GET'))).toHaveLength(2)
  const stored = JSON.stringify({ ...localStorage, ...sessionStorage })
  expect(stored).not.toContain('Stromrechnung')
  expect(stored).not.toContain('Musterstadt')
})

it('keeps nothing in the page after signing out', async () => {
  vi.spyOn(browserPage, 'reload').mockImplementation(() => undefined)
  const { fetchMock } = fakeServer({
    history: () => ({
      entries: [
        historyEntry(3, 'Wann kam der Abschlagsplan?', {
          result: 'answer',
          answer: 'Der Abschlagsplan kam im Februar.',
          sources: [abschlag],
          usedLetters: [abschlag],
          excludedMatches: 0,
        }),
      ],
      hasMore: false,
    }),
  })
  const client = renderPage(fetchMock)
  await ask('Wann muss ich die Stromrechnung bezahlen?')
  await screen.findByText(answer.answer, { ignore: liveRegion })
  await screen.findByText('Der Abschlagsplan kam im Februar.')
  act(() => endPage(client))
  // Gone at once, not only once the unused query is collected later.
  expect(client.getQueryCache().findAll({ queryKey: ['questions'] })).toEqual(
    [],
  )
  expect(await screen.findByText('Anmeldeseite')).toBeVisible()
  expect(screen.queryByText(/Stadtwerke Musterstadt/u)).toBeNull()
  expect(screen.queryByText(/Abschlagsplan/u)).toBeNull()
  expect(client.getMutationCache().getAll()).toEqual([])
  expect(client.getQueryCache().findAll({ queryKey: ['questions'] })).toEqual(
    [],
  )
  const stored = JSON.stringify({ ...localStorage, ...sessionStorage })
  expect(stored).not.toContain('Abschlagsplan')
  expect(stored).not.toContain('Stromrechnung')
})

it('cancels a running question when the page is left', async () => {
  const { fetchMock, pending } = heldFetch()
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  await user.click(screen.getByRole('link', { name: 'Woanders hin' }))
  expect(pending[0]!.signal?.aborted).toBe(true)
})

it('moves the focus to the question sent again with “Noch einmal versuchen”', async () => {
  const { fetchMock, pending } = heldFetch()
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  pending[0]!.resolve(
    Response.json({ code: 'question-provider-busy' }, { status: 503 }),
  )
  const card = questionCard('Wann kommt die Abrechnung?')
  await card.findByRole('alert')
  await user.click(card.getByRole('button', { name: 'Noch einmal versuchen' }))
  const again = questionCard('Wann kommt die Abrechnung?')
  expect(again.getByRole('status')).toBeVisible()
  expect(
    again.getByRole('heading', {
      level: 3,
      name: 'Deine Frage: Wann kommt die Abrechnung?',
    }),
  ).toHaveFocus()
})

it('leaves the focus in the field when an answer arrives while typing', async () => {
  const { fetchMock, pending } = heldFetch()
  renderPage(fetchMock)
  const user = await ask('Wann muss ich zahlen?')
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  await user.clear(field)
  await user.type(field, 'Nächste Frage')
  act(() => pending[0]!.resolve(Response.json(answer)))
  const live = await screen.findByText(answer.answer, {
    selector: '[aria-live="polite"]',
  })
  expect(live).toBeInTheDocument()
  await questionCard('Wann muss ich zahlen?').findByText(answer.answer)
  expect(field).toHaveFocus()
  expect(field).toHaveValue('Nächste Frage')
})

it('sends a new question right after “Abbrechen”', async () => {
  const { fetchMock, pending } = heldFetch()
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  await user.click(
    questionCard('Wann kommt die Abrechnung?').getByRole('button', {
      name: 'Abbrechen',
    }),
  )
  expect(pending[0]!.signal?.aborted).toBe(true)
  await user.keyboard('{Enter}')
  expect(pending).toHaveLength(2)
  expect(
    screen.getAllByRole('region', {
      name: 'Deine Frage: Wann kommt die Abrechnung?',
    }),
  ).toHaveLength(2)
  expect(screen.getByRole('status')).toHaveTextContent(
    'Ich suche in deinen Briefen und frage die KI …',
  )
  expect(screen.getByRole('button', { name: 'Fragen' })).toBeDisabled()
})

it('keeps “Noch einmal versuchen” locked and the failed card while another question runs', async () => {
  const { fetchMock, pending } = heldFetch()
  renderPage(fetchMock)
  const user = await ask('Wann kommt die Abrechnung?')
  pending[0]!.resolve(
    Response.json({ code: 'question-provider-busy' }, { status: 503 }),
  )
  const failed = questionCard('Wann kommt die Abrechnung?')
  await failed.findByRole('alert')
  const field = screen.getByRole('textbox', { name: 'Was möchtest du wissen?' })
  await user.clear(field)
  await user.type(field, 'Was kostet der Strom?{Enter}')
  const retry = failed.getByRole('button', { name: 'Noch einmal versuchen' })
  expect(retry).toBeDisabled()
  await user.click(retry)
  expect(pending).toHaveLength(2)
  expect(failed.getByRole('alert')).toBeVisible()
})

it('switches off the browser’s autocomplete for the question', () => {
  renderPage(respond(answer))
  expect(
    screen.getByRole('textbox', { name: 'Was möchtest du wissen?' }),
  ).toHaveAttribute('autocomplete', 'off')
})

it('forgets questions, answers and the history when the browser hides the page, and loads the history again when shown', async () => {
  const { fetchMock, log } = fakeServer({
    history: () => ({
      entries: [
        historyEntry(3, 'Wann kam der Abschlagsplan?', {
          result: 'answer',
          answer: 'Der Abschlagsplan kam im Februar.',
          sources: [abschlag],
          usedLetters: [abschlag],
          excludedMatches: 0,
        }),
      ],
      hasMore: false,
    }),
  })
  const client = renderPage(fetchMock)
  await ask('Wann muss ich die Stromrechnung bezahlen?')
  await screen.findByText(answer.answer, { ignore: liveRegion })
  await screen.findByText('Der Abschlagsplan kam im Februar.')
  act(() => {
    window.dispatchEvent(new Event('pagehide'))
  })
  expect(screen.queryByRole('region', { name: /^Deine Frage/u })).toBeNull()
  expect(screen.queryByText(/Stadtwerke Musterstadt/u)).toBeNull()
  expect(screen.queryByText(/Abschlagsplan/u)).toBeNull()
  expect(client.getQueryData(['questions', 'history'])).toBeUndefined()
  expect(log.filter((line) => line.startsWith('GET'))).toHaveLength(1)
  act(() => {
    window.dispatchEvent(
      new PageTransitionEvent('pageshow', { persisted: true }),
    )
  })
  expect(
    await screen.findByText('Der Abschlagsplan kam im Februar.'),
  ).toBeVisible()
  expect(log.filter((line) => line.startsWith('GET'))).toHaveLength(2)
})

describe('sums after the addendum', () => {
  const apart = {
    ...sum,
    status: 'all',
    period: null,
    totals: [],
    paidTotals: [{ currency: 'EUR', amountCents: 10000, count: 1 }],
    openTotals: [{ currency: 'EUR', amountCents: 11000, count: 1 }],
    paymentCount: 2,
    payments: [payment],
    morePayments: 0,
    privatePaymentsExcluded: 0,
    legacyPaymentsExcluded: 0,
  }

  it('shows paid and open apart and never adds them up', async () => {
    renderPage(respond(apart))
    await ask('Was habe ich mit den Stadtwerken?')
    const box = within(
      await screen.findByRole('region', { name: 'Vom Server berechnet' }),
    )
    expect(
      box.getByText('Summe der bezahlten und offenen Zahlungen'),
    ).toBeVisible()
    const paid = within(box.getByRole('group', { name: 'Bezahlt' }))
    expect(paid.getByText(/^100,00\s€$/u)).toBeVisible()
    expect(paid.getByText('aus 1 Zahlung')).toBeVisible()
    const open = within(box.getByRole('group', { name: 'Noch offen' }))
    expect(open.getByText(/^110,00\s€$/u)).toBeVisible()
    expect(
      box.getByText(
        'Bezahlt und offen werden nie zusammengezählt: Eine offene Mahnung kann dieselbe Forderung sein wie eine bezahlte Rechnung.',
      ),
    ).toBeVisible()
    expect(box.queryByText(/210,00/u)).toBeNull()
    expect(
      box.getByText(
        'Gerechnet wurde nach dem Absender „Stadtwerke“ (Name, andere Schreibweisen oder Empfänger der Zahlung).',
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        /^Vom Server berechnet: bezahlt 100,00\s€, noch offen 110,00\s€$/u,
        { selector: '[aria-live="polite"]' },
      ),
    ).toBeInTheDocument()
  })

  it('says “nichts” for a side without payments', async () => {
    renderPage(respond({ ...apart, openTotals: [] }))
    await ask('Was ist offen?')
    const box = within(
      await screen.findByRole('region', { name: 'Vom Server berechnet' }),
    )
    expect(
      within(box.getByRole('group', { name: 'Noch offen' })).getByText(
        'nichts',
      ),
    ).toBeVisible()
    expect(
      screen.getByText(
        /^Vom Server berechnet: bezahlt 100,00\s€, noch offen nichts$/u,
        { selector: '[aria-live="polite"]' },
      ),
    ).toBeInTheDocument()
  })

  it.each([
    [
      ['sender'],
      'Das habe ich nicht verstanden: den Absender. Frag bitte genauer.',
    ],
    [
      ['period'],
      'Das habe ich nicht verstanden: den Zeitraum. Frag bitte genauer.',
    ],
    [
      ['sender', 'period'],
      'Das habe ich nicht verstanden: den Absender und den Zeitraum. Frag bitte genauer.',
    ],
  ])('shows no amounts when %o is unclear', async (unclear, text) => {
    renderPage(
      respond({
        ...sum,
        basis: 'none',
        unclear,
        senderHint: '<b>XY</b>',
        senders: [],
        // Even if amounts came along, an unclear sum shows none.
        totals: [{ currency: 'EUR', amountCents: 4200, count: 1 }],
      }),
    )
    await ask('Wie viel habe ich an XY bezahlt?')
    const box = within(
      await screen.findByRole('region', { name: 'Vom Server berechnet' }),
    )
    expect(box.getByText(text)).toBeVisible()
    expect(
      box.getByText(
        'Deshalb hat PostFuchs nichts gerechnet und zeigt keinen Betrag.',
      ),
    ).toBeVisible()
    expect(
      box.getByText(
        'Zum Beispiel: „Wie viel habe ich 2026 an die Stadtwerke Musterstadt bezahlt?“',
      ),
    ).toBeVisible()
    expect(box.queryByText(/€/u)).toBeNull()
    expect(box.queryByText(/Zahlungen insgesamt/u)).toBeNull()
    expect(
      box.queryByRole('list', { name: 'Zahlungen in der Summe' }),
    ).toBeNull()
    expect(
      box.queryAllByText(
        'Als Absender hat die KI „<b>XY</b>“ erkannt. Dazu passt kein Absender in PostFuchs.',
      ),
    ).toHaveLength(unclear.includes('sender') ? 1 : 0)
    expect(
      screen.getByText(text, { selector: '[aria-live="polite"]' }),
    ).toBeInTheDocument()
  })

  it.each([
    [
      'words',
      'Gerechnet wurde mit Zahlungen aus Briefen, die zu diesen Wörtern passen: strom, <b>abschlag</b>',
    ],
    [
      'sender-and-words',
      'Gerechnet wurde nach dem Absender „Stadtwerke“ und mit Zahlungen aus Briefen, die zu diesen Wörtern passen: strom, <b>abschlag</b>',
    ],
    ['all', 'Gerechnet wurde mit allen Zahlungen im Zeitraum.'],
  ])('names the basis %s', async (basis, text) => {
    renderPage(respond({ ...sum, basis, words: ['strom', '<b>abschlag</b>'] }))
    await ask('Was habe ich für Strom bezahlt?')
    expect(
      await questionCard('Was habe ich für Strom bezahlt?').findByText(text),
    ).toBeVisible()
  })

  it('says why the sum is zero when no payment matches the words', async () => {
    renderPage(
      respond({
        ...sum,
        basis: 'words',
        words: ['hundesteuer'],
        senderHint: null,
        senders: [],
        totals: [],
        paidTotals: [],
        paymentCount: 0,
        payments: [],
        morePayments: 0,
      }),
    )
    await ask('Was habe ich an Hundesteuer bezahlt?')
    const card = questionCard('Was habe ich an Hundesteuer bezahlt?')
    expect(
      await card.findByText(
        'Keine gespeicherte Zahlung passt zu dieser Auswahl: zu den Wörtern hundesteuer, im Zeitraum 01.01.2026 bis 31.12.2026, nur bezahlte.',
      ),
    ).toBeVisible()
    expect(card.queryByText('Keine passende Zahlung gefunden.')).toBeNull()
  })

  it.each([
    [
      1,
      1,
      '1 Überweisung ohne Brief ist nicht mitgezählt.',
      'Bei 1 Überweisung weicht der Betrag von den Zahlungen ab. Gerechnet wurde mit den Beträgen der Zahlungen.',
    ],
    [
      3,
      2,
      '3 Überweisungen ohne Brief sind nicht mitgezählt.',
      'Bei 2 Überweisungen weicht der Betrag von den Zahlungen ab. Gerechnet wurde mit den Beträgen der Zahlungen.',
    ],
  ])(
    'notes %i transfers without a letter and %i with another amount',
    async (without, different, withoutText, differentText) => {
      renderPage(
        respond({
          ...sum,
          transfersWithoutLetterNotCounted: without,
          transfersWithDifferentAmount: different,
        }),
      )
      await ask('Was habe ich bezahlt?')
      const card = questionCard('Was habe ich bezahlt?')
      expect(await card.findByText(withoutText)).toBeVisible()
      expect(card.getByText(differentText)).toBeVisible()
    },
  )

  it('shows a sum from the history the same way', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({
        entries: [
          historyEntry(9, 'Was ist mit den Stadtwerken?', {
            ...sumFields,
            status: 'all',
            totals: [],
            paidTotals: [{ currency: 'EUR', amountCents: 10000, count: 1 }],
            openTotals: [{ currency: 'EUR', amountCents: 11000, count: 1 }],
            transfersWithoutLetterNotCounted: 2,
          }),
          historyEntry(8, 'Was habe ich an XY bezahlt?', {
            ...sumFields,
            basis: 'none',
            unclear: ['sender'],
            senderHint: 'XY',
            senders: [],
            totals: [],
            paymentCount: 0,
            payments: [],
          }),
        ],
        hasMore: false,
      }),
    })
    renderPage(fetchMock)
    const card = await findCard('Was ist mit den Stadtwerken?')
    expect(
      within(card.getByRole('group', { name: 'Noch offen' })).getByText(
        /^110,00\s€$/u,
      ),
    ).toBeVisible()
    expect(
      card.getByText('2 Überweisungen ohne Brief sind nicht mitgezählt.'),
    ).toBeVisible()
    const unclear = questionCard('Was habe ich an XY bezahlt?')
    expect(
      unclear.getByText(
        'Das habe ich nicht verstanden: den Absender. Frag bitte genauer.',
      ),
    ).toBeVisible()
    expect(unclear.queryByText(/€/u)).toBeNull()
  })
})

describe('how it searched after the addendum', () => {
  it.each([
    [
      'truncated',
      'Die Antwort der KI mit den Suchwörtern war abgeschnitten. PostFuchs hat deshalb nur mit den Wörtern deiner Frage gesucht.',
    ],
    [
      'invalid',
      'Die KI hat die Suchwörter in unbrauchbarer Form geliefert. PostFuchs hat deshalb nur mit den Wörtern deiner Frage gesucht.',
    ],
  ])('says why only the question was searched: %s', async (fallback, text) => {
    renderPage(
      respond({ ...answer, search: { ...search, criteria: false, fallback } }),
    )
    await ask('Was steht da?')
    const card = questionCard('Was steht da?')
    await userEvent.setup().click(await card.findByText('So wurde gesucht'))
    expect(card.getByText(text)).toBeVisible()
  })
})

describe('sections', () => {
  it('says once in the history that private letters are never included', async () => {
    const { fetchMock } = fakeServer()
    renderPage(fetchMock)
    const history = within(
      await screen.findByRole('region', { name: 'Verlauf' }),
    )
    expect(
      history.getByText(
        'Private Briefe und ihre Zahlungen sind in keiner dieser Antworten berücksichtigt.',
      ),
    ).toBeVisible()
  })

  it('keeps cancelled, failed and unsaved questions apart from the history', async () => {
    let calls = 0
    const { fetchMock } = fakeServer({
      ask: () => {
        calls++
        if (calls === 1)
          return Response.json(
            { code: 'question-provider-busy' },
            { status: 503 },
          )
        if (calls === 2)
          return Response.json({ ...answer, saved: false, historyId: null })
        return Response.json(answer)
      },
    })
    renderPage(fetchMock)
    await historyLoaded()
    const user = userEvent.setup()
    const field = screen.getByRole('textbox', {
      name: 'Was möchtest du wissen?',
    })
    await user.type(field, 'Erste Frage{Enter}')
    await (await findCard('Erste Frage')).findByRole('alert')
    await user.clear(field)
    await user.type(field, 'Zweite Frage{Enter}')
    await (
      await findCard('Zweite Frage')
    ).findByText('Diese Antwort konnte nicht im Verlauf gespeichert werden.')
    await user.clear(field)
    await user.type(field, 'Dritte Frage{Enter}')
    await (await findCard('Dritte Frage')).findByText(answer.answer)

    const recent = screen.getByRole('region', { name: 'Gerade gefragt' })
    expect(
      within(recent).getByText(
        'Diese Fragen stehen nicht im Verlauf. Verlässt du die Seite, sind sie weg.',
      ),
    ).toBeVisible()
    const headings = (region: HTMLElement) =>
      within(region)
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent)
    expect(headings(recent)).toEqual([
      'Deine Frage: Zweite Frage',
      'Deine Frage: Erste Frage',
    ])
    expect(headings(screen.getByRole('region', { name: 'Verlauf' }))).toEqual([
      'Deine Frage: Dritte Frage',
    ])
    // Both sections sit right under the page heading.
    expect(
      screen
        .getAllByRole('heading', { level: 2 })
        .map((heading) => heading.textContent),
    ).toEqual(['Gerade gefragt', 'Verlauf'])
  })

  it('has no section for questions just asked while there are none', async () => {
    renderPage(respond(answer))
    await historyLoaded()
    expect(screen.queryByRole('region', { name: 'Gerade gefragt' })).toBeNull()
  })
})

describe('after the independent review', () => {
  const entry = (id: number, question: string) =>
    historyEntry(id, question, {
      result: 'answer',
      answer: `Antwort zu ${question}`,
      sources: [],
      usedLetters: [abschlag],
      excludedMatches: 0,
    })

  it('shows no search details under a sum', async () => {
    renderPage(respond(sum))
    await ask('Was habe ich bezahlt?')
    const card = questionCard('Was habe ich bezahlt?')
    await card.findByRole('region', { name: 'Vom Server berechnet' })
    expect(card.queryByText('So wurde gesucht')).toBeNull()
    expect(card.queryByText(/Suchwörter der KI/u)).toBeNull()
  })

  it('moves the focus to the heading “Verlauf” after deleting everything', async () => {
    const { fetchMock } = fakeServer({
      history: () => ({ entries: [entry(3, 'Alte Frage')], hasMore: false }),
    })
    renderPage(fetchMock)
    const user = userEvent.setup()
    await user.click(
      await screen.findByRole('button', { name: 'Ganzen Verlauf löschen' }),
    )
    await user.click(screen.getByRole('button', { name: 'Alles löschen' }))
    await screen.findByText(
      'Der Verlauf ist leer. Beantwortete Fragen erscheinen hier.',
    )
    await vi.waitFor(() =>
      expect(
        screen.getByRole('heading', { level: 2, name: 'Verlauf' }),
      ).toHaveFocus(),
    )
  })

  it('locks “Ganzen Verlauf löschen” while a question runs and says why', async () => {
    const { fetchMock, pending } = heldFetch()
    const answerHistory = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input, init) =>
      String(input).startsWith('/api/questions/history')
        ? Promise.resolve(
            Response.json({
              entries: [entry(3, 'Alte Frage')],
              hasMore: false,
            }),
          )
        : answerHistory(input, init),
    )
    renderPage(fetchMock)
    await findCard('Alte Frage')
    await ask('Wann kommt die Abrechnung?')
    const button = screen.getByRole('button', {
      name: 'Ganzen Verlauf löschen',
    })
    expect(button).toBeDisabled()
    expect(button).toHaveAccessibleDescription(
      'Geht erst, wenn die laufende Frage fertig ist.',
    )
    act(() => pending[0]!.resolve(Response.json(answer)))
    await vi.waitFor(() => expect(button).toBeEnabled())
    expect(
      screen.queryByText('Geht erst, wenn die laufende Frage fertig ist.'),
    ).toBeNull()
  })

  it('loads older entries once all shown ones are deleted, and keeps “Ganzen Verlauf löschen”', async () => {
    const { fetchMock, log } = fakeServer({
      history: (url) =>
        url.includes('before=3')
          ? { entries: [entry(2, 'Ältere Frage')], hasMore: false }
          : { entries: [entry(3, 'Neuere Frage')], hasMore: true },
    })
    renderPage(fetchMock)
    const user = userEvent.setup()
    await user.click(
      await (
        await findCard('Neuere Frage')
      ).findByRole('button', {
        name: 'Aus dem Verlauf löschen: Neuere Frage',
      }),
    )
    expect(await findCard('Ältere Frage')).toBeTruthy()
    expect(
      screen.queryByText(
        'Der Verlauf ist leer. Beantwortete Fragen erscheinen hier.',
      ),
    ).toBeNull()
    expect(
      screen.getByRole('button', { name: 'Ganzen Verlauf löschen' }),
    ).toBeVisible()
    expect([...log].sort()).toEqual([
      'DELETE /api/questions/history/3',
      'GET /api/questions/history?limit=20',
      'GET /api/questions/history?limit=20&before=3',
    ])
  })

  it('keeps the focus in the field when a card moves into the history while typing', async () => {
    const { fetchMock, pending } = heldFetch()
    renderPage(fetchMock)
    const user = await ask('Wann kommt die Abrechnung?')
    pending[0]!.resolve(
      Response.json({ code: 'question-provider-busy' }, { status: 503 }),
    )
    const failed = questionCard('Wann kommt die Abrechnung?')
    await failed.findByRole('alert')
    // "Noch einmal versuchen" moves the focus to the card once ...
    await user.click(
      failed.getByRole('button', { name: 'Noch einmal versuchen' }),
    )
    // ... then the next question is typed while the answer comes.
    const field = screen.getByRole('textbox', {
      name: 'Was möchtest du wissen?',
    })
    await user.click(field)
    await user.clear(field)
    await user.type(field, 'Nächste Frage')
    act(() => pending[1]!.resolve(Response.json(answer)))
    await within(
      await screen.findByRole('region', { name: 'Verlauf' }),
    ).findByText(answer.answer)
    expect(field).toHaveFocus()
    expect(field).toHaveValue('Nächste Frage')
  })

  it('shortens a long question in the name of its delete button', async () => {
    const long =
      'Wann genau muss ich die Jahresabrechnung der Stadtwerke Musterstadt für das ganze Jahr bezahlen?'
    const { fetchMock } = fakeServer({
      history: () => ({ entries: [entry(3, long)], hasMore: false }),
    })
    renderPage(fetchMock)
    expect(
      await (
        await findCard(long)
      ).findByRole('button', {
        name: 'Aus dem Verlauf löschen: Wann genau muss ich die Jahresabrechnung der Stadtwerke Mus…',
      }),
    ).toBeVisible()
  })

  it('sorts fresh and loaded entries by their place in the history', async () => {
    let calls = 0
    const { fetchMock } = fakeServer({
      ask: { ...answer, historyId: 8 },
      history: () =>
        ++calls === 1
          ? { entries: [entry(5, 'Fünfte Frage')], hasMore: false }
          : {
              // Meanwhile asked in another tab: a newer entry.
              entries: [entry(9, 'Neunte Frage'), entry(5, 'Fünfte Frage')],
              hasMore: false,
            },
    })
    const client = renderPage(fetchMock)
    await findCard('Fünfte Frage')
    await ask('Achte Frage')
    await questionCard('Achte Frage').findByText(answer.answer)
    await act(() => client.refetchQueries({ queryKey: ['questions'] }))
    await findCard('Neunte Frage')
    expect(
      within(screen.getByRole('region', { name: 'Verlauf' }))
        .getAllByRole('heading', { level: 3 })
        .map((heading) => heading.textContent),
    ).toEqual([
      'Deine Frage: Neunte Frage',
      'Deine Frage: Achte Frage',
      'Deine Frage: Fünfte Frage',
    ])
  })

  it('stops paging at an empty page although more were announced', async () => {
    const { fetchMock, log } = fakeServer({
      history: () => ({ entries: [], hasMore: true }),
    })
    renderPage(fetchMock)
    await historyLoaded()
    await new Promise((resolve) => setTimeout(resolve, 50))
    // Without a cursor nothing more can be asked for; no endless loading.
    expect(log).toEqual(['GET /api/questions/history?limit=20'])
    expect(screen.queryByRole('button', { name: 'Ältere anzeigen' })).toBeNull()
  })

  it('does not bring back old cards after signing in again, and loads the history anew', async () => {
    vi.spyOn(browserPage, 'reload').mockImplementation(() => undefined)
    const { fetchMock, log } = fakeServer({
      history: () => ({ entries: [entry(3, 'Alte Frage')], hasMore: false }),
    })
    const client = renderPage(fetchMock)
    await ask('Frische Frage')
    await questionCard('Frische Frage').findByText(answer.answer)
    act(() => endPage(client))
    await screen.findByText('Anmeldeseite')
    // The ended page sends nothing more and reloads; signed in again, the
    // reloaded page starts with a new query client.
    cleanup()
    renderPage(fetchMock)
    expect(await findCard('Alte Frage')).toBeTruthy()
    expect(
      screen.queryByRole('region', { name: 'Deine Frage: Frische Frage' }),
    ).toBeNull()
    expect(log.filter((line) => line.startsWith('GET'))).toHaveLength(2)
  })
})
