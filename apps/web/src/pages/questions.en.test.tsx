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
}

function renderPage(body: unknown, status = 200) {
  const fetchMock = vi.fn<typeof fetch>(async () =>
    Response.json(body, { status }),
  )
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

it('shows the page in English', () => {
  renderPage(answer)
  expect(
    screen.getByRole('heading', {
      level: 1,
      name: 'Questions about your letters',
    }),
  ).toBeVisible()
  expect(
    screen.getByText(
      'PostFuchs searches at your home first. Only your question and matching excerpts from letters the AI has already analysed are sent to it. Private letters and your notes stay out.',
    ),
  ).toBeVisible()
  expect(
    screen.getByRole('textbox', { name: 'What would you like to know?' }),
  ).toHaveAccessibleDescription(
    'Questions and answers are not saved. 0 of 500 characters',
  )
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
    card.getByRole('heading', { level: 3, name: 'From these letters' })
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

it('says that nothing was found and nothing was sent', async () => {
  renderPage({ result: 'no-matches', excludedMatches: 0 })
  const card = await ask('What does the lease say?')
  expect(
    await card.findByText(
      'I found nothing about this in your letters. Nothing was sent to the AI.',
    ),
  ).toBeVisible()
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
    renderPage({ result: 'no-matches', excludedMatches })
    const card = await ask('What does the lease say?')
    expect(
      await card.findByText(
        'I found nothing about this in your letters that may be sent to the AI. Nothing was sent to the AI.',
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
  expect(fetchMock).not.toHaveBeenCalled()
})

it('marks a cancelled question in English and says it may have cost something', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>(
      (_, init) =>
        new Promise<Response>((_resolve, reject) =>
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
      'The question may still have cost something. The cost overview then lists it with an unknown cost.',
    ),
  ).toBeVisible()
})
