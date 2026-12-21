import '@testing-library/jest-dom/vitest'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { QuestionsPage } from './questions'

const strom = {
  documentId: 12,
  subject: 'Annual electricity bill 2026',
  senderName: 'Example Utilities',
  letterDate: '2026-11-20',
}
const plan = {
  documentId: 7,
  subject: 'Instalment plan',
  senderName: 'Example Utilities',
  letterDate: '2026-02-03',
}
const answer = {
  result: 'answer',
  answer: 'The bill from Example Utilities is due on 15 December 2026.',
  sources: [strom],
  usedLetters: [strom, plan],
  excludedMatches: 2,
  provider: 'openai',
  model: 'gpt-example',
  cost: { currency: 'USD', microUsd: 18450 },
  privateMatches: [],
  privateLettersExist: false,
  saved: true,
  historyId: 4,
  search: {
    criteria: true,
    fallback: null,
    words: [],
    senderHint: null,
    period: null,
  },
}

function noMatches(excludedMatches: number) {
  // Undefined fields fall out of the JSON body.
  return {
    ...answer,
    result: 'no-matches',
    answer: undefined,
    sources: undefined,
    usedLetters: undefined,
    excludedMatches,
  }
}

const emptyHistory = { entries: [], hasMore: false }

/** Answers questions with `body`, the history with `history`. */
function server(body: unknown, status = 200, history: unknown = emptyHistory) {
  return vi.fn<typeof fetch>(async (input) =>
    String(input).startsWith('/api/questions/history')
      ? Response.json(history)
      : Response.json(body, { status }),
  )
}

function renderPage(body: unknown, status = 200, history?: unknown) {
  const fetchMock = server(body, status, history)
  vi.stubGlobal('fetch', fetchMock)
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <QuestionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  return fetchMock
}

async function ask(text: string) {
  const user = userEvent.setup()
  await user.type(
    screen.getByRole('textbox', { name: 'What would you like to know?' }),
    text,
  )
  await user.click(screen.getByRole('button', { name: 'Ask' }))
  return within(screen.getByRole('region', { name: `Your question: ${text}` }))
}

beforeEach(async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-GB'])
  await setLanguage('en')
})

afterEach(async () => {
  cleanup()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  await setLanguage('de')
})

it('shows the page in English', async () => {
  renderPage(answer)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Questions about your letters',
    }),
  ).toBeVisible()
  expect(
    within(
      screen.getByRole('list', {
        name: 'PostFuchs answers your question in two steps:',
      }),
    )
      .getAllByRole('listitem')
      .map((item) => item.textContent),
  ).toEqual([
    "First only your question goes to the AI, together with today's date. It suggests search words and a period.",
    'PostFuchs searches with them at your home. Then excerpts from matching letters the AI has already analysed go to the AI. Private letters and your notes stay out.',
  ])
  expect(
    screen.getByText(
      'If the AI recognises a question about a total in the first step, PostFuchs works it out itself. Then no letter and no payment goes to the AI. If it does not, PostFuchs answers the question like any other from letter excerpts – the AI does not add anything up and says so. Every answer shows what went to the AI.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('textbox', { name: 'What would you like to know?' }),
  ).toHaveAccessibleDescription(
    'Your question always goes to the AI – even if PostFuchs then finds nothing. Do not write anything the AI should not know. Questions and answers go into your history. It stays at your home. 0 of 500 characters',
  )
  expect(
    await screen.findByText(
      'The history is empty. Answered questions will appear here.',
    ),
  ).toBeVisible()
  expect(
    screen.getByText(
      'The history stays at your home and never goes to the AI. Each account sees only its own, at most 200 entries. If a letter is deleted for good or becomes private, the entries about it disappear.',
    ),
  ).toBeVisible()
  expect(
    within(
      screen.getByRole('list', { name: 'Or try one of these questions:' }),
    ).getAllByRole('button'),
  ).toHaveLength(3)
})

it('shows an answer with its letters, cost and excluded matches', async () => {
  renderPage(answer)
  const card = await ask('When is the electricity bill due?')
  expect(
    await card.findByText(
      'The bill from Example Utilities is due on 15 December 2026.',
    ),
  ).toBeVisible()
  const sources = within(
    card.getByRole('heading', { level: 4, name: 'From these letters' })
      .parentElement!,
  )
  expect(
    sources.getByRole('link', {
      name: 'Annual electricity bill 2026 (opens in a new tab)',
    }),
  ).toHaveAttribute('href', '/ablage/12')
  expect(sources.getByText('20/11/2026')).toBeVisible()
  expect(sources.queryByText('Instalment plan')).toBeNull()
  expect(
    card.getByText(
      '2 more matching letters were left out because they are private or have not been analysed by this provider yet.',
    ),
  ).toBeVisible()
  expect(card.getByText('Sent to the AI: 2 letters')).toBeVisible()
  expect(
    card.getByText('Provider: OpenAI (ChatGPT), model: gpt-example'),
  ).toBeInTheDocument()
  expect(card.getByText('Cost of this question: US$0.02')).toBeVisible()
  expect(
    card.getByText(
      'The subject, summary and text excerpts of these letters went to the AI. Sender and date only as written in the letter – not your own changes.',
    ),
  ).toBeInTheDocument()
})

it('shows an answer without sources, one excluded letter and unknown cost', async () => {
  renderPage({
    ...answer,
    answer: 'Your letters do not say.',
    sources: [],
    usedLetters: [plan],
    excludedMatches: 1,
    cost: { currency: 'USD', microUsd: null },
  })
  const card = await ask('What is the standing charge?')
  expect(await card.findByText('Your letters do not say.')).toBeVisible()
  expect(
    card.getByText(
      'The letters sent to the AI did not say anything that fits.',
    ),
  ).toBeVisible()
  expect(card.getByText('Sent to the AI: 1 letter')).toBeVisible()
  expect(
    card.getByText(
      '1 more matching letter was left out because it is private or has not been analysed by this provider yet.',
    ),
  ).toBeVisible()
  expect(card.getByText('Cost of this question: unknown')).toBeVisible()
})

it('says that nothing was found and only the question went to the AI', async () => {
  renderPage({ ...noMatches(0), privateLettersExist: true })
  const card = await ask('What does the lease say?')
  expect(
    await card.findByText(
      'I found nothing about this in your letters. Only your question went to the AI, no letter.',
    ),
  ).toBeVisible()
  expect(card.getByText('Private letters are not included here.')).toBeVisible()
  expect(card.getByText('Cost of this question: US$0.02')).toBeVisible()
})

it.each([
  [
    1,
    '1 matching letter was left out because it is private or has not been analysed by this provider yet.',
  ],
  [
    4,
    '4 matching letters were left out because they are private or have not been analysed by this provider yet.',
  ],
])(
  'names %i matching letter(s) that could not be sent',
  async (excludedMatches, text) => {
    renderPage(noMatches(excludedMatches))
    const card = await ask('What does the lease say?')
    expect(
      await card.findByText(
        'I found nothing about this in your letters that may be sent to the AI. Only your question went to the AI, no letter.',
      ),
    ).toBeVisible()
    expect(card.getByText(text)).toBeVisible()
  },
)

it.each([
  [
    409,
    'question-ai-key-missing',
    'Questions about your letters need an AI key. You can enter one in the settings.',
    true,
  ],
  [
    409,
    'question-held',
    'The analysis is paused right now (see Settings → AI). While it is, PostFuchs does not send questions either.',
    true,
  ],
  [
    502,
    'question-provider-auth',
    'The AI provider rejected the key. Check it in the settings.',
    true,
  ],
  [
    502,
    'question-provider-billing',
    'Your credit with the AI provider has run out or a spending limit has been reached.',
    false,
  ],
  [
    503,
    'question-provider-busy',
    'The AI provider is busy right now. Try again in a few minutes.',
    false,
  ],
  [
    503,
    'question-provider-unreachable',
    'The AI provider cannot be reached right now or did not answer in time. Try again later.',
    false,
  ],
  [
    502,
    'question-provider-refused',
    'The AI provider refused the question.',
    false,
  ],
  [
    502,
    'question-model-unavailable',
    'The selected model is not available from the AI provider. Check the model name in the settings.',
    true,
  ],
  [
    502,
    'question-provider-failed',
    'The AI provider did not give a usable answer. Try again.',
    false,
  ],
  [
    429,
    'rate-limited',
    'Too many questions have been asked just now. Try again later – this can take up to an hour.',
    false,
  ],
])('shows %i %s in English', async (status, code, text, settingsLink) => {
  renderPage({ code, message: 'Server-Satz' }, status)
  const card = await ask('When does the bill come?')
  expect(await card.findByRole('alert')).toHaveTextContent(text)
  expect(
    card.queryAllByRole('link', { name: 'Go to the AI settings' }),
  ).toHaveLength(settingsLink ? 1 : 0)
  expect(card.getByRole('button', { name: 'Try again' })).toBeEnabled()
})

it('says in English that nothing was sent when offline', async () => {
  const { onlineManager } = await import('@tanstack/react-query')
  const fetchMock = renderPage(answer)
  onlineManager.setOnline(false)
  try {
    const card = await ask('When does the bill come?')
    expect(await card.findByRole('alert')).toHaveTextContent(
      'You are offline. Nothing was sent.',
    )
  } finally {
    onlineManager.setOnline(true)
  }
  expect(
    fetchMock.mock.calls.filter(([url]) => url === '/api/questions'),
  ).toEqual([])
})

it('marks a cancelled question in English and says it may have cost something', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>((input, init) =>
      String(input).startsWith('/api/questions/history')
        ? Promise.resolve(Response.json(emptyHistory))
        : new Promise<Response>((_resolve, reject) =>
            init?.signal?.addEventListener('abort', () =>
              reject(new DOMException('Cancelled', 'AbortError')),
            ),
          ),
    ),
  )
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <QuestionsPage />
      </MemoryRouter>
    </QueryClientProvider>,
  )
  const card = await ask('When does the bill come?')
  await userEvent.setup().click(card.getByRole('button', { name: 'Cancel' }))
  expect(
    card.getByText('Cancelled.', { ignore: 'script, style, [aria-live]' }),
  ).toBeVisible()
  expect(
    card.getByText(
      'The question may still have cost something. The cost overview then shows it.',
    ),
  ).toBeVisible()
})

const sumFields = {
  result: 'sum',
  status: 'paid',
  senderHint: 'Utilities',
  senders: [
    { senderId: 3, name: 'Example Utilities' },
    { senderId: 4, name: 'Sample Water' },
  ],
  recipientMatched: true,
  period: { from: '2026-01-01', to: null },
  totals: [
    { currency: 'EUR', amountCents: 44400, count: 1 },
    { currency: 'GBP', amountCents: 12050, count: 2 },
  ],
  paymentCount: 3,
  payments: [
    {
      paymentId: 88,
      letter: plan,
      recipient: 'Example Utilities',
      amountCents: 44400,
      currency: 'EUR',
      status: 'offen',
      date: '2026-12-01',
      dateKind: 'due',
    },
  ],
  morePayments: 2,
  privatePaymentsExcluded: 1,
  legacyPaymentsExcluded: 3,
  basis: 'sender',
  words: [],
  unclear: [],
  paidTotals: [],
  openTotals: [],
  transfersWithoutLetterNotCounted: 0,
  transfersWithDifferentAmount: 0,
}

it('shows a sum in English with both currencies, its notes and the private hint', async () => {
  renderPage({
    ...answer,
    ...sumFields,
    answer: undefined,
    sources: undefined,
    usedLetters: undefined,
    excludedMatches: undefined,
    privateMatches: undefined,
    privateLettersExist: true,
  })
  const card = await ask('How much did I pay the utilities?')
  const box = within(
    await card.findByRole('region', { name: 'Worked out by the server' }),
  )
  expect(
    box.getByText(
      'PostFuchs did the sum at your home, not the AI. Only what is saved in PostFuchs as a payment counts. Only your question went to the AI, no letter and no payment.',
    ),
  ).toBeVisible()
  expect(box.getByText('Total of paid payments')).toBeVisible()
  expect(box.getAllByText('€444.00')).toHaveLength(2)
  expect(box.getByText('from 1 payment')).toBeVisible()
  expect(box.getByText('£120.50')).toBeVisible()
  expect(box.getByText('from 2 payments')).toBeVisible()
  expect(box.getByText('3 payments in total')).toBeVisible()
  expect(box.getByText('Period: from 01/01/2026')).toBeVisible()
  expect(
    box.getByText('Senders: Example Utilities, Sample Water'),
  ).toBeVisible()
  expect(
    box.getByText(
      'Several senders match “Utilities”. All of them are included.',
    ),
  ).toBeVisible()
  expect(
    box.getByText(
      'Payments whose recipient matches “Utilities” are included as well.',
    ),
  ).toBeVisible()
  expect(box.getByText('open · due on 01/12/2026')).toBeVisible()
  expect(box.getByText('and 2 more')).toBeVisible()
  expect(
    box.getByText('1 matching payment from a private letter is not included.'),
  ).toBeVisible()
  expect(
    box.getByText(
      '3 matching payments from old letters are not counted because they count as settled.',
    ),
  ).toBeVisible()
  expect(
    card.getByText('Private letters and their payments are not included here.'),
  ).toBeVisible()
})

it('lists private matches and how it searched in English', async () => {
  renderPage({
    ...answer,
    privateMatches: [
      {
        documentId: 31,
        subject: 'Bank statement November',
        senderName: 'Example Bank',
        letterDate: '2026-11-30',
      },
    ],
    privateLettersExist: true,
    search: {
      criteria: false,
      fallback: 'truncated',
      words: ['instalment'],
      senderHint: 'Example',
      period: { from: null, to: '2026-06-30' },
    },
  })
  const card = await ask('What is my instalment?')
  expect(
    await card.findByRole('heading', {
      level: 4,
      name: 'Found in private letters – not sent to the AI',
    }),
  ).toBeVisible()
  expect(
    card.getByRole('link', {
      name: 'Bank statement November (opens in a new tab)',
    }),
  ).toHaveAttribute('href', '/ablage/31')
  expect(
    card.getByText(
      'Only the period until 30/06/2026 was searched. Letters outside it are not included.',
    ),
  ).toBeVisible()
  await userEvent.setup().click(card.getByText('How it searched'))
  expect(
    card.getByText(
      "The AI's answer with the search words was cut off. So PostFuchs searched only with the words of your question.",
    ),
  ).toBeVisible()
  expect(
    card.getByText(
      'Search words from the AI, in addition to the words of your question: instalment',
    ),
  ).toBeVisible()
  expect(card.getByText('Sender hint: Example')).toBeVisible()
  expect(card.getByText('Period: until 30/06/2026')).toBeVisible()
})

it('shows the history in English and asks before deleting all of it', async () => {
  renderPage(answer, 200, {
    entries: [
      {
        id: 9,
        askedAt: '2026-12-01T09:30:00.000Z',
        question: 'How much did I pay?',
        provider: 'openai',
        model: 'gpt-example',
        cost: { currency: 'USD', microUsd: 2100 },
        privateMatchCount: 1,
        hiddenLetters: 1,
        outcome: { ...sumFields, senderHint: null, senders: [] },
      },
    ],
    hasMore: true,
  })
  const card = within(
    await screen.findByRole('region', {
      name: 'Your question: How much did I pay?',
    }),
  )
  expect(card.getByText('Asked on 01/12/2026')).toBeVisible()
  expect(card.getByText('Senders: all')).toBeVisible()
  expect(
    card.getByText(
      '1 letter from the list of payments is no longer available (in the bin or private). The list is shorter because of it; the total is from the time of the question.',
    ),
  ).toBeVisible()
  expect(
    card.getByText(
      '1 private letter matched the search. It did not go to the AI.',
    ),
  ).toBeVisible()
  expect(
    card.getByRole('button', {
      name: 'Delete from history: How much did I pay?',
    }),
  ).toBeVisible()
  expect(screen.getByRole('button', { name: 'Show older' })).toBeVisible()
  await userEvent
    .setup()
    .click(screen.getByRole('button', { name: 'Delete whole history' }))
  const dialog = within(
    screen.getByRole('dialog', { name: 'Delete the whole history?' }),
  )
  expect(
    dialog.getByText(
      'All your questions and answers in the history will be deleted. This cannot be undone. The costs in the cost overview stay.',
    ),
  ).toBeVisible()
  expect(
    dialog.getByRole('button', { name: 'Delete everything' }),
  ).toBeVisible()
})

it('says in English when an answer could not be saved', async () => {
  renderPage({ ...answer, saved: false, historyId: null })
  const card = await ask('When is the bill due?')
  expect(
    await card.findByText('This answer could not be saved in the history.'),
  ).toBeVisible()
})

it('shows paid and open apart, the basis and transfer notes in English', async () => {
  renderPage({
    ...answer,
    ...sumFields,
    answer: undefined,
    sources: undefined,
    usedLetters: undefined,
    excludedMatches: undefined,
    privateMatches: undefined,
    status: 'all',
    basis: 'sender-and-words',
    words: ['electricity'],
    totals: [],
    paidTotals: [{ currency: 'EUR', amountCents: 10000, count: 1 }],
    openTotals: [{ currency: 'EUR', amountCents: 11000, count: 1 }],
    transfersWithoutLetterNotCounted: 2,
    transfersWithDifferentAmount: 1,
  })
  const card = await ask('What about electricity?')
  const box = within(
    await card.findByRole('region', { name: 'Worked out by the server' }),
  )
  expect(
    within(box.getByRole('group', { name: 'Paid' })).getByText('€100.00'),
  ).toBeVisible()
  expect(
    within(box.getByRole('group', { name: 'Still open' })).getByText('€110.00'),
  ).toBeVisible()
  expect(
    box.getByText(
      'Paid and open are never added up: an open reminder can be the same claim as a paid invoice.',
    ),
  ).toBeVisible()
  expect(
    box.getByText(
      'Worked out by the sender “Utilities” and with payments from letters that match these words: electricity',
    ),
  ).toBeVisible()
  expect(
    box.getByText('2 transfers without a letter are not counted.'),
  ).toBeVisible()
  expect(
    box.getByText(
      'For 1 transfer the amount differs from the payments. The total uses the amounts of the payments.',
    ),
  ).toBeVisible()
})

it('shows no amounts for an unclear period in English', async () => {
  renderPage({
    ...answer,
    ...sumFields,
    answer: undefined,
    sources: undefined,
    usedLetters: undefined,
    excludedMatches: undefined,
    privateMatches: undefined,
    basis: 'none',
    unclear: ['period'],
  })
  const card = await ask('What did I pay last Smarch?')
  const box = within(
    await card.findByRole('region', { name: 'Worked out by the server' }),
  )
  expect(
    box.getByText(
      'I did not understand the period. Please ask more precisely.',
    ),
  ).toBeVisible()
  expect(
    box.getByText(
      'For example: “How much did I pay Example Utilities in 2026?”',
    ),
  ).toBeVisible()
  expect(box.queryByText(/€/u)).toBeNull()
})
