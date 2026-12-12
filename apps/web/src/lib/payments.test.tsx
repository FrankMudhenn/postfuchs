import { expect, it } from 'vitest'
import {
  amountForCopy,
  formatAmount,
  formatIban,
  formatTotals,
  reopenedHint,
  reopenedText,
  sumByCurrency,
} from '@/lib/payments'

it('formats amounts the German way', () => {
  expect(formatAmount(123456, 'EUR')).toBe('1.234,56\u00a0€')
  expect(formatAmount(4200, 'CHF')).toBe('42,00\u00a0CHF')
})

it('copies the amount as a banking app expects it, without currency', () => {
  expect(amountForCopy(12845)).toBe('128,45')
  expect(amountForCopy(123456)).toBe('1234,56')
  expect(amountForCopy(5)).toBe('0,05')
})

it('groups an IBAN in fours', () => {
  expect(formatIban('DE89370400440532013000')).toBe(
    'DE89 3704 0044 0532 0130 00',
  )
})

it('adds up per currency, euro first', () => {
  const totals = sumByCurrency([
    { amountCents: 4200, currency: 'CHF' },
    { amountCents: 1000, currency: 'EUR' },
    { amountCents: 2345, currency: 'EUR' },
  ])
  expect(totals).toEqual([
    { currency: 'EUR', amountCents: 3345 },
    { currency: 'CHF', amountCents: 4200 },
  ])
  expect(formatTotals(totals)).toBe('33,45\u00a0€ + 42,00\u00a0CHF')
  expect(formatTotals([])).toBe('0,00\u00a0€')
})

it('says which reopened payments are open and which a newer letter supersedes', () => {
  expect(reopenedText({ ids: [1], superseded: [] })).toBe(
    'Die Zahlung ist wieder offen.',
  )
  expect(reopenedText({ ids: [1, 2, 3, 4, 5], superseded: [] })).toBe(
    '5 Zahlungen sind wieder offen.',
  )
  expect(reopenedText({ ids: [1], superseded: [1] })).toBe(
    'Eine Zahlung bleibt geschlossen, weil es im selben Vorgang einen neueren Brief gibt oder ihr Brief im Altbestand liegt.',
  )
  expect(reopenedText({ ids: [1, 2], superseded: [2] })).toBe(
    '1 Zahlung ist wieder offen. Eine Zahlung bleibt geschlossen, weil es im selben Vorgang einen neueren Brief gibt oder ihr Brief im Altbestand liegt.',
  )
})

it('names the reopening payment only when the reminder hint does not (#35)', () => {
  const paid = {
    paymentId: 4,
    documentId: 8,
    status: 'bezahlt' as const,
    amountCents: 10000,
    paidCents: 10000,
    currency: 'EUR',
    paidAt: '2026-10-10',
    settledAt: '2026-10-10 18:00:00.000',
  }
  const nothingToPay = {
    ...paid,
    paymentId: 6,
    status: 'nicht_zu_bezahlen' as const,
    paidAt: null,
  }
  const paidInCase = {
    paidCents: 10000,
    payments: [paid],
    suggestedRemainderCents: 2000,
    invoiceNumberMatches: true,
  }
  expect(reopenedHint({ reopenedAfter: paid, paidInCase })).toBeNull()
  expect(reopenedHint({ reopenedAfter: nothingToPay, paidInCase })).toEqual(
    nothingToPay,
  )
  expect(reopenedHint({ reopenedAfter: paid, paidInCase: null })).toEqual(paid)
  expect(reopenedHint({ reopenedAfter: null, paidInCase })).toBeNull()
})
