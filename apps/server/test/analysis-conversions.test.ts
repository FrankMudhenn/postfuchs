import { expect, it } from 'vitest'
import {
  convertExtraction,
  normalizeReference,
  toAmountCents,
  toAmountCentsLenient,
  toCalendarDate,
} from '../src/analysis/conversions.js'
import { backoffMs, nextAttemptAt } from '../src/analysis/queue.js'
import { normalizeSenderName } from '../src/analysis/senders.js'
import { letters } from './letters/letters.js'

it.each([
  ['1234.5', 123450],
  ['0.07', 7],
  [' 5 ', 500],
  ['999999999.99', 99999999999],
  ['0.00', 0],
  ['1.234,56', null],
  ['-5.00', null],
  ['12.345', null],
  ['', null],
  ['1000000000.00', null],
  ['1e2', null],
  ['+5', null],
])('converts amount %j to cents', (value, cents) => {
  expect(toAmountCents(value)).toBe(cents)
})

it.each([
  ['2024-02-29', '2024-02-29'],
  ['2026-02-28', '2026-02-28'],
  ['2026-02-30', null],
  ['2025-02-29', null],
  ['2026-04-31', null],
  ['2026-00-01', null],
  ['2026-01-00', null],
  ['2026-2-01', null],
  ['2026-01-01T00:00:00.000Z', null],
])('validates calendar date %s', (date, expected) => {
  expect(toCalendarDate(date)).toBe(expected)
})

it.each([
  ['Stadtwerke Musterstadt GmbH', 'stadtwerke musterstadt'],
  ['STADTWERKE MUSTERSTADT', 'stadtwerke musterstadt'],
  ['Stadtwerke Musterstadt GmbH & Co. KG', 'stadtwerke musterstadt'],
  ['Stadtwerke  Musterstadt', 'stadtwerke musterstadt'],
  ['Müller Versicherung AG', 'mueller versicherung'],
  ['Mueller Versicherung', 'mueller versicherung'],
  ['Mu\u0308ller Versicherung AG', 'mueller versicherung'],
  ['Straße für Dörfer – Cafés e.V.', 'strasse fuer doerfer cafes'],
  ['Beispiel UG (haftungsbeschränkt)', 'beispiel'],
  ['AG Beispiel KGaA', 'ag beispiel'],
  ['GmbH', ''],
])('normalizes sender %s', (name, key) => {
  expect(normalizeSenderName(name)).toBe(key)
})

it.each([
  [' re-2026 / 0815. ', 'RE20260815'],
  ['12 3/45-67.8', '12345678'],
  [null, ''],
])('normalizes reference %s', (reference, key) => {
  expect(normalizeReference(reference)).toBe(key)
})

it.each([
  [0, 60_000],
  [1, 60_000],
  [2, 300_000],
  [3, 1_800_000],
  [4, 7_200_000],
  [5, 21_600_000],
  [6, 86_400_000],
  [7, 86_400_000],
  [8, 86_400_000],
  [9, 86_400_000],
  [40, 86_400_000],
])('uses the documented backoff for attempt %d', (attempt, delay) => {
  expect(backoffMs(attempt)).toBe(delay)
})

it('flags unreasonable amounts, dates, currency and dunning level while keeping valid amounts', () => {
  const result = convertExtraction({
    ...letters.mahnung.expected,
    letter_date: '2026-02-30',
    tasks: [],
    uncertain_fields: ['sender_name', 'payment.due_date'],
    payment: {
      ...letters.mahnung.expected.payment,
      amount: ' 128.45 ',
      principal_amount: '1.234,56',
      currency: 'eur',
      due_date: '2026-02-30',
      dunning_level: 12,
    },
  })
  expect(result.letterDate).toBeNull()
  expect(result.payment).toMatchObject({
    amountCents: 12845,
    principalCents: 123456,
    currency: 'EUR',
    dueDate: null,
    dunningLevel: 3,
  })
  expect([...result.uncertain].sort()).toEqual([
    'letter_date',
    'payment.currency',
    'payment.due_date',
    'payment.dunning_level',
    'payment.principal_amount',
    'sender_name',
  ])
  expect(
    convertExtraction({
      ...letters.mahnung.expected,
      payment: { ...letters.mahnung.expected.payment, dunning_level: 0 },
    }).payment?.dunningLevel,
  ).toBe(1)
})

it.each([
  ['1.234,56', 123456],
  ['1234,56', 123456],
  ['128,45 €', 12845],
  ['EUR 5', 500],
  ['1.234', 123400],
  ['133.45', 13345],
  ['50,-', 5000],
  ['EUR1.234,56', 123456],
  ['1.234,56EUR', 123456],
  ['1,234.56', 123456],
  ['1 234,56 €', 123456],
  ['1\u202f234,56 EUR', 123456],
  ['1 234.56 EUR', 123456],
  ['1 234,– €', 123400],
  ['1 234,- EUR', 123400],
  ['1\u2009234,– €', 123400],
  ['1\u2009234,56 €', 123456],
  ['100 EUR 20 EUR', null],
  ['12 34', null],
  ['EUR 120 €', null],
  ['-5,00', null],
  ['zwölf Euro', null],
  ['', null],
])('reads the amount %j leniently as %s cents', (amount, cents) => {
  expect(toAmountCentsLenient(amount)).toBe(cents)
})

it.each([
  ['network', 1, null],
  ['timeout', 1, null],
  ['server_error', 1, null],
  ['receipt_unknown', 1, null],
  ['rate_limit', 1, '2026-11-21T10:01:00.000Z'],
  ['billing', 9, '2026-11-22T10:00:00.000Z'],
  ['auth', 3, '2026-11-21T10:30:00.000Z'],
  ['refusal', 1, null],
  ['refusal', 3, null],
  ['invalid_output', 1, null],
  ['max_tokens', 1, null],
  ['file_too_large', 3, null],
  ['apply_failed', 1, null],
  ['apply_failed', 3, null],
  ['file_path_rejected', 1, null],
] as const)(
  'schedules the next attempt after %s at attempt %d',
  (code, attempts, expected) => {
    expect(
      nextAttemptAt(code, attempts, new Date('2026-11-21T10:00:00.000Z')),
    ).toBe(expected)
  },
)

it.each([
  ['usd', 'USD', true],
  [' chf ', 'CHF', true],
  ['EUR', 'EUR', false],
  ['Euro', 'EUR', true],
])('keeps the readable currency %j as %s', (currency, code, uncertain) => {
  const result = convertExtraction({
    ...letters.rechnung.expected,
    payment: { ...letters.rechnung.expected.payment!, currency },
  })
  expect(result.payment?.currency).toBe(code)
  expect(result.uncertain.has('payment.currency')).toBe(uncertain)
})
