import { afterEach, expect, it, vi } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import {
  daysLabel,
  deferralHint,
  formatAmount,
  paymentStatusLabel,
  paymentStatusLabels,
} from '@/lib/payments'
import { invoiceCount } from '@/lib/transfers'

afterEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  await setLanguage('de')
})

it('formats amounts and reads payment status labels in the current language', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en-GB'])
  expect(formatAmount(123456, 'EUR')).toBe('1.234,56\u00a0€')
  expect(paymentStatusLabels.offen).toBe('Offen')

  await setLanguage('en')
  expect(formatAmount(123456, 'EUR')).toBe('€1,234.56')
  expect(formatAmount(123456, 'GBP')).toBe('£1,234.56')
  expect(formatAmount(123456, 'unknown')).toBe('1,234.56 unknown')
  expect(paymentStatusLabel('bezahlt')).toBe('Paid')
  expect(paymentStatusLabels.offen).toBe('Open')
})

it('uses English singular and plural forms for invoices and days', async () => {
  await setLanguage('en')
  expect(invoiceCount(1)).toBe('1 invoice')
  expect(invoiceCount(2)).toBe('2 invoices')
  expect(daysLabel(1)).toBe('1 day')
  expect(daysLabel(3)).toBe('3 days')
})

it('words deferral hints in English so they fit payments and tasks', async () => {
  await setLanguage('en')
  const deferral = {
    state: 'frist' as const,
    until: '2026-12-16',
    newLetter: null,
  }
  // The date format comes from a shared helper; only the wording is checked.
  expect(deferralHint(deferral, null, true)).toMatch(
    /^Deferred until \S+\. Back because of the appointment\.$/,
  )
  expect(deferralHint(deferral, null)).toMatch(
    /^Deferred until \S+\. Back because of the deadline\.$/,
  )
})
