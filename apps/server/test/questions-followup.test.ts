// "Fragen an deine Briefe", stage 2, after review: what changes while the
// provider works, sums that never reach wider than the question, the
// first step's limits, and further edges. All data is invented.
import { maxHistoryEntries, questionResponseSchema } from '@postfuchs/shared'
import { expect, it, onTestFinished } from 'vitest'
import type { Answerer, Usage } from '../src/analysis/provider.js'
import { markPrivate } from '../src/analysis/release.js'
import { buildApp } from '../src/app.js'
import { deactivateAccount } from '../src/auth/accounts.js'
import { loadConfig, Secret } from '../src/config.js'
import { questionRuns } from '../src/db/schema.js'
import { cleanCriteria, matchSenders } from '../src/questions/criteria.js'
import { saveHistory } from '../src/questions/history.js'
import { askQuestion, type QuestionOptions } from '../src/questions/service.js'
import { contentWords, sumPayments } from '../src/questions/sum.js'
import { apiClient } from './api-client.js'
import { apiError, fakeAnthropic, message } from './fake-anthropic.js'
import { openAiError, openAiResponse } from './fake-openai.js'
import { tempEnvironment } from './fixtures.js'
import {
  claudeCriteria,
  questionDatabase,
  seedLetter,
} from './questions-fixture.js'

type Database = ReturnType<typeof questionDatabase>

const now = () => new Date('2026-12-21T10:00:00.000Z')
const anthropicKey = 'sk-ant-erfunden-Nachtrag5Eiche2Linde-4K3J'

const usage: Usage = {
  model: 'claude-opus-5-5',
  stopReason: 'end_turn',
  inputTokens: 100,
  outputTokens: 20,
  cacheCreationInputTokens: 0,
  cacheReadInputTokens: 0,
  usagePartial: false,
}

const noSuggestion = {
  kind: 'find_letters' as const,
  words: [],
  sender: null,
  from: null,
  to: null,
  payment_status: null,
}

/** An account row of its own, for the history. */
function seedAccount(database: Database, username = 'ida.test') {
  return Number(
    database.sqlite
      .prepare(
        `INSERT INTO user_account (username, password_hash, display_name)
         VALUES (?, 'erfunden', ?)`,
      )
      .run(username, username).lastInsertRowid,
  )
}

/** Service options with a fake answerer; `during` runs while it answers. */
function options(
  database: Database,
  answerer: Partial<Answerer> = {},
): QuestionOptions {
  return {
    database,
    aiSettings: {
      resolve: () => ({
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        apiKey: new Secret(anthropicKey),
      }),
      hold: () => undefined,
    },
    answerer: () => ({
      provider: 'anthropic',
      model: 'claude-opus-5-5',
      answer: () =>
        Promise.resolve({
          result: { answer: 'Erfundene Antwort.', sources: ['B1', 'B2'] },
          usage,
        }),
      criteria: () => Promise.resolve({ result: noSuggestion, usage }),
      ...answerer,
    }),
    now,
  }
}

function historyCount(database: Database) {
  return database.sqlite
    .prepare('SELECT count(*) FROM question_history')
    .pluck()
    .get()
}

// 1. A letter changes while the provider works.

it.each([
  [
    'becomes private',
    (database: Database, id: number) =>
      expect(markPrivate(database.db, id, now())).toBe(true),
  ],
  [
    'goes to the trash',
    (database: Database, id: number) =>
      database.sqlite
        .prepare('UPDATE document SET deleted_at = ? WHERE id = ?')
        .run('2026-12-21T10:00:30.000Z', id),
  ],
])(
  'keeps no entry and names no letter that %s while the provider answers',
  async (_name, change) => {
    const database = questionDatabase()
    const account = seedAccount(database)
    const kept = seedLetter(database, {
      ocrText: 'Abschlag Kupferhain Erlenbach',
      subject: 'Bleibt',
    })
    const changed = seedLetter(database, {
      ocrText: 'Abschlag Kupferhain Heimlichkeit',
      subject: 'Wird privat Titel Wegwarte',
    })
    const outcome = await askQuestion(
      options(database, {
        answer: () => {
          change(database, changed)
          return Promise.resolve({
            result: { answer: 'Erfundene Antwort.', sources: ['B1', 'B2'] },
            usage,
          })
        },
      }),
      'Abschlag Kupferhain',
      undefined,
      account,
    )
    // The answer still arrives; the letter is no longer named.
    expect(outcome.response).toMatchObject({
      result: 'answer',
      answer: 'Erfundene Antwort.',
      sources: [{ documentId: kept }],
      usedLetters: [{ documentId: kept }],
      saved: false,
      historyId: null,
    })
    expect(JSON.stringify(outcome.response)).not.toContain('Wegwarte')
    expect(historyCount(database)).toBe(0)
  },
)

it('keeps no entry when the account is removed while the provider answers', async () => {
  const database = questionDatabase()
  seedAccount(database, 'erstes.konto')
  const account = seedAccount(database)
  seedLetter(database, { ocrText: 'Abschlag Kupferhain' })
  const outcome = await askQuestion(
    options(database, {
      answer: () => {
        deactivateAccount(database.db, account)
        return Promise.resolve({
          result: { answer: 'Erfundene Antwort.', sources: ['B1'] },
          usage,
        })
      },
    }),
    'Abschlag Kupferhain',
    undefined,
    account,
  )
  expect(outcome.response).toMatchObject({ saved: false, historyId: null })
  expect(historyCount(database)).toBe(0)
})

it('keeps the entry when nothing changed meanwhile', async () => {
  const database = questionDatabase()
  const account = seedAccount(database)
  seedLetter(database, { ocrText: 'Abschlag Kupferhain' })
  const outcome = await askQuestion(
    options(database),
    'Abschlag Kupferhain',
    undefined,
    account,
  )
  expect(outcome.response).toMatchObject({ saved: true, historyId: 1 })
})

it('keeps at most 200 entries per account by default', () => {
  const database = questionDatabase()
  const account = seedAccount(database)
  expect(maxHistoryEntries).toBe(200)
  for (let index = 1; index <= 201; index += 1)
    saveHistory(database, {
      accountId: account,
      askedAt: '2026-12-21T10:00:00.000Z',
      question: `Frage ${index}`,
      stored: {
        provider: 'anthropic',
        model: 'claude-opus-5-5',
        cost: { currency: 'USD', microUsd: 0 },
        privateMatchCount: 0,
        outcome: { result: 'no-matches', excludedMatches: 0 },
      },
      letters: [],
    })
  expect(historyCount(database)).toBe(200)
  expect(
    database.sqlite
      .prepare('SELECT min(id) FROM question_history')
      .pluck()
      .get(),
  ).toBe(2)
})

// 3. Sums never reach wider than the question.

let caseNumber = 0
function seedPayment(
  database: Database,
  payment: {
    documentId: number
    amountCents: number
    status: 'offen' | 'bezahlt'
    paidAt?: string | null
    dueDate?: string | null
    caseId?: number
    transferId?: number | null
    recipient?: string
  },
) {
  caseNumber += 1
  const caseId =
    payment.caseId ??
    Number(
      database.sqlite
        .prepare(
          `INSERT INTO "case" (title, sender_id)
           SELECT ?, sender_id FROM document WHERE id = ?`,
        )
        .run(`Vorgang ${caseNumber}`, payment.documentId).lastInsertRowid,
    )
  database.sqlite
    .prepare(
      `INSERT INTO payment (case_id, document_id, amount_cents, status,
         recipient, paid_at, due_date, transfer_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      caseId,
      payment.documentId,
      payment.amountCents,
      payment.status,
      payment.recipient ?? 'Empfänger',
      payment.paidAt ?? null,
      payment.dueDate ?? null,
      payment.transferId ?? null,
    )
  return caseId
}

it('finds the content words of a sum question, without words of paying and periods', () => {
  expect(contentWords('Wie viel habe ich 2026 für Strom bezahlt?', [])).toEqual(
    ['strom'],
  )
  expect(
    contentWords('Wie viel habe ich letztes Jahr insgesamt gezahlt?', []),
  ).toEqual([])
  expect(
    contentWords('Was habe ich im März an die Stadtwerke für Wasser bezahlt?', [
      'Stadtwerke',
    ]),
  ).toEqual(['wasser'])
})

it('sums only payments of letters about the content words, and says so', () => {
  const database = questionDatabase()
  const power = seedLetter(database, {
    ocrText: 'Ihre Stromrechnung für das Jahr',
    senderName: 'Energie Nord',
  })
  const water = seedLetter(database, {
    ocrText: 'Ihre Wasserrechnung für das Jahr',
    senderName: 'Wasser Süd',
  })
  seedPayment(database, {
    documentId: power,
    amountCents: 5000,
    status: 'bezahlt',
    paidAt: '2026-05-01',
  })
  seedPayment(database, {
    documentId: water,
    amountCents: 3000,
    status: 'bezahlt',
    paidAt: '2026-05-02',
  })
  const request = {
    status: 'paid' as const,
    senderHint: null,
    senders: [],
    period: { from: '2026-01-01', to: '2026-12-31' },
    rejected: [],
  }
  expect(
    sumPayments(database.sqlite, { ...request, words: ['strom'] }),
  ).toMatchObject({
    basis: 'words',
    words: ['strom'],
    totals: [{ currency: 'EUR', amountCents: 5000, count: 1 }],
  })
  // Only without any content word: everything in the period.
  expect(sumPayments(database.sqlite, { ...request, words: [] })).toMatchObject(
    {
      basis: 'all',
      totals: [{ currency: 'EUR', amountCents: 8000, count: 2 }],
    },
  )
  // A content word no letter has: nothing, not everything.
  expect(
    sumPayments(database.sqlite, { ...request, words: ['gas'] }),
  ).toMatchObject({ basis: 'words', totals: [], paymentCount: 0 })
})

it('does not sum when the provider named a sender or period it cannot use', () => {
  const database = questionDatabase()
  const id = seedLetter(database, {
    ocrText: 'Rechnung',
    senderName: 'Stadtwerke Musterstadt',
  })
  seedPayment(database, {
    documentId: id,
    amountCents: 5000,
    status: 'bezahlt',
    paidAt: '2026-05-01',
  })
  const base = {
    status: 'paid' as const,
    senderHint: null,
    senders: [],
    period: null,
    words: [],
  }
  expect(
    sumPayments(database.sqlite, { ...base, rejected: ['period'] }),
  ).toMatchObject({
    basis: 'none',
    unclear: ['period'],
    totals: [],
    paidTotals: [],
    paymentCount: 0,
  })
  expect(
    sumPayments(database.sqlite, {
      ...base,
      senderHint: 'Gaswerk',
      rejected: [],
    }),
  ).toMatchObject({ basis: 'none', unclear: ['sender'], totals: [] })
  // The first step's own judgement: an end before the start, an unusable name.
  expect(
    cleanCriteria(
      {
        ...noSuggestion,
        kind: 'sum_payments',
        sender: '!!!',
        from: '2026-12-31',
        to: '2026-01-01',
      },
      [],
    ).rejected,
  ).toEqual(['sender', 'period'])
})

it('matches short senders like "DB" only as a whole word', () => {
  const database = questionDatabase()
  seedLetter(database, { ocrText: 'x', senderName: 'DB Vertrieb GmbH' })
  seedLetter(database, { ocrText: 'y', senderName: 'Gutshof Odbach' })
  expect(
    matchSenders(database.sqlite, 'DB').map((sender) => sender.name),
  ).toEqual(['DB Vertrieb GmbH'])
  expect(cleanCriteria({ ...noSuggestion, sender: 'O2' }, []).senderHint).toBe(
    'O2',
  )
  expect(cleanCriteria({ ...noSuggestion, sender: 'O' }, []).rejected).toEqual([
    'sender',
  ])
})

// 5. Paid and open apart.

it('never adds a paid invoice and the open reminder of the same claim', () => {
  const database = questionDatabase()
  const invoice = seedLetter(database, {
    ocrText: 'Rechnung',
    senderName: 'Stadtwerke Musterstadt',
  })
  const reminder = seedLetter(database, {
    ocrText: 'Mahnung',
    senderName: 'Stadtwerke Musterstadt',
  })
  const caseId = seedPayment(database, {
    documentId: invoice,
    amountCents: 10000,
    status: 'bezahlt',
    paidAt: '2026-10-01',
  })
  seedPayment(database, {
    documentId: reminder,
    amountCents: 11000,
    status: 'offen',
    dueDate: '2026-12-31',
    caseId,
  })
  const senderId = database.sqlite
    .prepare('SELECT sender_id FROM document WHERE id = ?')
    .pluck()
    .get(invoice) as number
  const sum = sumPayments(database.sqlite, {
    status: 'all',
    senderHint: 'Stadtwerke',
    senders: [{ senderId, name: 'Stadtwerke Musterstadt' }],
    period: null,
    words: [],
    rejected: [],
  })
  expect(sum).toMatchObject({
    basis: 'sender',
    totals: [],
    paidTotals: [{ currency: 'EUR', amountCents: 10000, count: 1 }],
    openTotals: [{ currency: 'EUR', amountCents: 11000, count: 1 }],
    paymentCount: 2,
  })
})

// 4. Transfers.

it('counts transfers without a letter and differing transfers, without summing them', () => {
  const database = questionDatabase()
  const id = seedLetter(database, {
    ocrText: 'Rechnung',
    senderName: 'Stadtwerke Musterstadt',
  })
  const senderId = database.sqlite
    .prepare('SELECT sender_id FROM document WHERE id = ?')
    .pluck()
    .get(id) as number
  const transfer = (amount: number, paidAt: string) =>
    Number(
      database.sqlite
        .prepare(
          `INSERT INTO transfer (amount_cents, currency, paid_at, sender_id, created_at)
           VALUES (?, 'EUR', ?, ?, '2026-01-01')`,
        )
        .run(amount, paidAt, senderId).lastInsertRowid,
    )
  // Paid 650 for a payment of 600: differs.
  seedPayment(database, {
    documentId: id,
    amountCents: 600,
    status: 'bezahlt',
    paidAt: '2026-03-01',
    transferId: transfer(650, '2026-03-01'),
  })
  // Entered without a letter: one in the period, one before it.
  transfer(9900, '2026-04-01')
  transfer(9900, '2025-04-01')
  const sum = sumPayments(database.sqlite, {
    status: 'paid',
    senderHint: 'Stadtwerke',
    senders: [{ senderId, name: 'Stadtwerke Musterstadt' }],
    period: { from: '2026-01-01', to: '2026-12-31' },
    words: [],
    rejected: [],
  })
  expect(sum).toMatchObject({
    totals: [{ currency: 'EUR', amountCents: 600, count: 1 }],
    transfersWithoutLetterNotCounted: 1,
    transfersWithDifferentAmount: 1,
  })
})

// 6. and 7. The first step's edges, over the real request.

async function startApp(provider: 'anthropic' | 'openai' = 'anthropic') {
  const config = loadConfig(tempEnvironment())
  const fake = fakeAnthropic()
  const app = buildApp(
    config,
    { enabled: false },
    { analysis: { fetch: fake.fetch, start: false }, now },
  )
  onTestFinished(() => app.close())
  await app.ready()
  const database = questionDatabase(config)
  const client = apiClient(app)
  await client.signUp('Ida.Test', 'synthetic-questions-password-5')
  const key = await client.send('PUT', `/api/settings/ai/keys/${provider}`, {
    apiKey:
      provider === 'anthropic'
        ? anthropicKey
        : 'sk-proj-erfunden-Nachtrag3Ulme8Esche-5H4G',
  })
  expect(key.statusCode).toBe(200)
  if (provider === 'openai')
    expect(
      (
        await client.send('PATCH', '/api/settings/ai', {
          activeProvider: 'openai',
        })
      ).statusCode,
    ).toBe(200)
  return { fake, database, client }
}

function claudeAnswer(sources: string[]) {
  return message(null, {
    content: [
      {
        type: 'text',
        text: JSON.stringify({ answer: 'Erfundene Antwort.', sources }),
      },
    ],
  })
}

it('marks a first step cut off at the output limit', async () => {
  const { fake, database, client } = await startApp()
  seedLetter(database, { ocrText: 'Abschlag Wasser' })
  fake.replies.push(
    message(null, {
      stopReason: 'max_tokens',
      content: [{ type: 'text', text: '{"kind":"find' }],
      usage: { input_tokens: 100, output_tokens: 1200 },
    }),
    claudeAnswer(['B1']),
  )
  const response = await client.send('POST', '/api/questions', {
    question: 'Abschlag Wasser?',
  })
  expect(response.statusCode).toBe(200)
  expect(questionResponseSchema.parse(response.json())).toMatchObject({
    result: 'answer',
    // 100 and 1200 tokens (400 + 24000) plus the answer's 842 and 209 (7548).
    cost: { currency: 'USD', microUsd: 31948 },
    search: { criteria: false, fallback: 'truncated' },
  })
})

it('counts a first step that timed out as unknown cost and still answers', async () => {
  const { fake, database, client } = await startApp()
  seedLetter(database, { ocrText: 'Abschlag Wasser' })
  fake.replies.push(apiError(408, 'timeout_error'), claudeAnswer(['B1']))
  const response = await client.send('POST', '/api/questions', {
    question: 'Abschlag Wasser?',
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    result: 'answer',
    cost: { currency: 'USD', microUsd: null },
    search: { criteria: false, fallback: 'error' },
  })
  expect(
    database.db
      .select()
      .from(questionRuns)
      .all()
      .map(({ step, errorCode, usagePartial }) => ({
        step,
        errorCode,
        usagePartial,
      })),
  ).toEqual([
    { step: 'criteria', errorCode: 'timeout', usagePartial: true },
    { step: 'answer', errorCode: null, usagePartial: false },
  ])
})

it('falls back with OpenAI as well', async () => {
  const { fake, database, client } = await startApp('openai')
  const id = seedLetter(database, {
    ocrText: 'Abschlag Wasser',
    runs: [{ provider: 'openai', outcome: 'complete' }],
  })
  fake.replies.push(
    openAiError(500, 'server_error'),
    openAiResponse(null, {
      content: [
        {
          type: 'output_text',
          text: JSON.stringify({ answer: 'Antwort.', sources: ['B1'] }),
          annotations: [],
        },
      ],
    }),
  )
  const response = await client.send('POST', '/api/questions', {
    question: 'Abschlag Wasser?',
  })
  expect(response.statusCode).toBe(200)
  expect(response.json()).toMatchObject({
    result: 'answer',
    provider: 'openai',
    usedLetters: [{ documentId: id }],
    search: { criteria: false, fallback: 'error' },
  })
})

it.each([
  ['billing', 502, 'question-provider-billing'],
  ['model_unavailable', 502, 'question-model-unavailable'],
] as const)(
  'stops at %s in the first step and sends no letter',
  async (code, status, apiCode) => {
    const database = questionDatabase()
    const account = seedAccount(database)
    seedLetter(database, { ocrText: 'Abschlag Kupferhain' })
    let answered = 0
    const outcome = await askQuestion(
      options(database, {
        criteria: () => Promise.resolve({ errorCode: code }),
        answer: () => {
          answered += 1
          return Promise.resolve({ errorCode: 'unknown' })
        },
      }),
      'Abschlag Kupferhain',
      undefined,
      account,
    )
    expect(outcome).toEqual({ error: { status, code: apiCode } })
    expect(answered).toBe(0)
    expect(historyCount(database)).toBe(0)
  },
)

it('needs the CSRF header to delete one entry', async () => {
  const { fake, database, client } = await startApp()
  seedLetter(database, { ocrText: 'Abschlag Wasser' })
  fake.replies.push(claudeCriteria(), claudeAnswer(['B1']))
  await client.send('POST', '/api/questions', { question: 'Abschlag?' })
  const refused = await client.send(
    'DELETE',
    '/api/questions/history/1',
    undefined,
    null,
  )
  expect(refused.statusCode).toBe(403)
  expect(historyCount(database)).toBe(1)
})

it('lists at most 8 private matches and keeps their count', async () => {
  const database = questionDatabase()
  const account = seedAccount(database)
  seedLetter(database, { ocrText: 'Abschlag Kupferhain' })
  for (let index = 0; index < 10; index += 1)
    seedLetter(database, {
      source: 'privat',
      ocrText: `Abschlag Kupferhain privat ${index}`,
    })
  const outcome = await askQuestion(
    options(database),
    'Abschlag Kupferhain',
    undefined,
    account,
  )
  if (outcome.response?.result !== 'answer') throw new Error('Antwort erwartet')
  expect(outcome.response.privateMatches).toHaveLength(8)
  expect(
    JSON.parse(
      database.sqlite
        .prepare('SELECT outcome FROM question_history')
        .pluck()
        .get() as string,
    ),
  ).toMatchObject({ privateMatchCount: 10 })
})
