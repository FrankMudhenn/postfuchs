import { afterEach, describe, expect, it, vi } from 'vitest'
import { amountNotations, readAmount, writeAmount } from '@/lib/amount-input'
import {
  amountInput,
  parseAmount as parseContractAmount,
} from '@/lib/contracts'
import { setLanguage } from '@/lib/i18n'
import { amountForCopy, formatAmount } from '@/lib/payments'
import { parseAmount as parseTransferAmount } from '@/lib/transfers'

afterEach(async () => {
  vi.restoreAllMocks()
  localStorage.clear()
  await setLanguage('de')
})

async function use(language: 'de' | 'en', browser: string) {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue([browser])
  await setLanguage(language)
}

describe('German amounts', () => {
  it.each([
    ['1234', 123400],
    ['1234,5', 123450],
    ['1234,56', 123456],
    ['1.234', 123400],
    ['1.234,56', 123456],
    ['12.345.678,90', 1234567890],
    ['0,00', 0],
    ['12,50 €', 1250],
    ['  7 ', 700],
  ])('reads %j as %i cents', async (text, cents) => {
    await use('de', 'de-DE')
    expect(readAmount(text)).toBe(cents)
  })

  it.each([
    '12.50',
    '1.5',
    '1,234',
    '1.23',
    '1 234,56',
    "1'234.56",
    '1,234.56',
    '€ 12',
    'EUR 12',
    '12,5,0',
    '-5',
    '1.2345',
    'abc',
    '€',
    '12 € €',
    '90071992547409,93',
  ])('rejects %j', async (text) => {
    await use('de', 'de-DE')
    expect(readAmount(text)).toBe('invalid')
  })
})

describe('English amounts', () => {
  it.each([
    ['1234', 123400],
    ['1234.5', 123450],
    ['1234.56', 123456],
    ['1,234.56', 123456],
    ['1,234.5', 123450],
    ['12,345,678.90', 1234567890],
    ['0.00', 0],
    ['€12.50', 1250],
    ['€ 12.50', 1250],
    ['12.50 €', 1250],
  ])('reads %j as %i cents', async (text, cents) => {
    await use('en', 'en-GB')
    expect(readAmount(text)).toBe(cents)
  })

  it.each([
    '1,234',
    '12,50',
    '12,5',
    '1.234',
    '1.234,56',
    '1 234.56',
    "1'234.56",
    'EUR 12.50',
    '1,23.45',
    '-5',
    'abc',
    '1,234.',
    '.5',
    '1.',
    '0,123.45',
    '€12.50€',
    '€ 12 €',
    '€',
    '€ €',
    '1e3',
    '90071992547409.93',
  ])('rejects %j', async (text) => {
    await use('en', 'en-GB')
    expect(readAmount(text)).toBe('invalid')
  })
})

it('reads an empty field as no amount', async () => {
  await use('en', 'en-US')
  expect(readAmount('  ')).toBeNull()
  expect(parseContractAmount('')).toBeNull()
  expect(parseTransferAmount('')).toBeNull()
})

it.each([
  ['de', 'de-DE', '1234,56'],
  ['de', 'de-AT', '1234,56'],
  ['de', 'de-CH', '1234,56'],
  ['en', 'en-GB', '1234.56'],
  ['en', 'en-US', '1234.56'],
  ['en', 'en-AU', '1234.56'],
  ['en', 'en-IE', '1234.56'],
  ['en', 'en-NZ', '1234.56'],
] as const)(
  '%s with browser %s fills fields as %j and reads them back',
  async (language, browser, written) => {
    await use(language, browser)
    expect(writeAmount(123456)).toBe(written)
    expect(amountInput(123456)).toBe(written)
    expect(readAmount(written)).toBe(123456)
    expect(parseContractAmount(written)).toBe(123456)
    expect(parseTransferAmount(written)).toBe(123456)
    expect(writeAmount(5)).toBe(language === 'de' ? '0,05' : '0.05')
    expect(readAmount(writeAmount(5))).toBe(5)
  },
)

it.each([
  ['de', 'de-DE', '1.234,56 €', 123456],
  ['de', 'de-AT', '1.234,56 €', 123456],
  ['de', 'de-CH', '1.234,56 €', 123456],
  ['en', 'en-GB', '€1,234.56', 123456],
  ['en', 'en-US', '€1,234.56', 123456],
  ['en', 'en-AU', 'EUR 1,234.56', 'invalid'],
  ['en', 'en-IE', '€1,234.56', 123456],
  ['en', 'en-NZ', '€1,234.56', 123456],
] as const)(
  '%s with browser %s shows %j, which is never mistaken for another amount',
  async (language, browser, shown, read) => {
    await use(language, browser)
    expect(formatAmount(123456, 'EUR')).toBe(shown)
    expect(readAmount(shown)).toBe(read)
  },
)

it.each(['de', 'en'] as const)(
  'copies the amount for the banking app as 1234,56 in %s',
  async (language) => {
    // The banking app reads the copied value, not PostFuchs: it stays in the
    // German notation for every display language (decided in #133).
    await use(language, language === 'de' ? 'de-DE' : 'en-GB')
    expect(amountForCopy(123456)).toBe('1234,56')
  },
)

it('limits transfer amounts to more than zero', async () => {
  await use('en', 'en-GB')
  expect(parseTransferAmount('0.00')).toBeNull()
  expect(parseTransferAmount('1,234')).toBeNull()
  expect(parseTransferAmount('0.01')).toBe(1)
})

it('limits English transfer amounts to the highest transfer amount', async () => {
  await use('en', 'en-GB')
  expect(parseTransferAmount('1,000,000,000.00')).toBeNull()
  expect(parseTransferAmount('999,999,999.99')).toBe(99999999999)
})

it('has an amount notation for every language of the interface', () => {
  const languages = Object.keys(import.meta.glob('../locales/*/meta.json'))
    .map((path) => path.split('/')[2]!)
    .sort()
  expect(languages.length).toBeGreaterThan(1)
  expect(Object.keys(amountNotations).sort()).toEqual(languages)
})
