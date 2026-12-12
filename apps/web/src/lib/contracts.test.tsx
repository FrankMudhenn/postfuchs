import type { ContractSummary } from '@postfuchs/shared'
import { describe, expect, it } from 'vitest'
import {
  amountInput,
  formatMoney,
  matchesSearch,
  parseAmount,
  yearlyCents,
} from '@/lib/contracts'

describe('Beträge', () => {
  it('reads amounts the way they are typed in Germany', () => {
    expect(parseAmount('9,90')).toBe(990)
    expect(parseAmount('9,9')).toBe(990)
    expect(parseAmount(' 12 ')).toBe(1200)
    expect(parseAmount('1.234,50 €')).toBe(123450)
    expect(parseAmount('')).toBeNull()
    expect(parseAmount('9.90')).toBe('invalid')
    expect(parseAmount('12,345')).toBe('invalid')
    expect(parseAmount('-5')).toBe('invalid')
    expect(parseAmount('zehn')).toBe('invalid')
  })

  it('shows amounts as typed and as money', () => {
    expect(amountInput(990)).toBe('9,90')
    expect(amountInput(123405)).toBe('1234,05')
    expect(amountInput(null)).toBe('')
    expect(formatMoney(123450).replace(/\s/gu, ' ')).toBe('1.234,50 €')
  })

  it('adds up a year of premiums', () => {
    expect(
      yearlyCents({ premiumCents: 990, premiumInterval: 'monatlich' }),
    ).toBe(11880)
    expect(
      yearlyCents({ premiumCents: 2500, premiumInterval: 'vierteljährlich' }),
    ).toBe(10000)
    expect(
      yearlyCents({ premiumCents: 6000, premiumInterval: 'halbjährlich' }),
    ).toBe(12000)
    expect(
      yearlyCents({ premiumCents: 8000, premiumInterval: 'jährlich' }),
    ).toBe(8000)
    expect(
      yearlyCents({ premiumCents: 5000, premiumInterval: 'einmalig' }),
    ).toBe(0)
    expect(yearlyCents({ premiumCents: 990, premiumInterval: null })).toBe(null)
  })
})

describe('Suche', () => {
  const contract: ContractSummary = {
    id: 1,
    category: 'energie',
    title: 'Ökostrom',
    provider: { id: 1, name: 'Stadtwerke Erfunden' },
    contractNumber: 'ST-12 345/6',
    premiumCents: null,
    premiumInterval: null,
    endDate: null,
    noticePeriod: null,
    nextPremiumChange: null,
    endedOn: null,
    documentCount: 0,
    openPaymentCount: 0,
    userFields: [],
    uncertainFields: [],
  }

  it('finds contracts by provider, category and contract number', () => {
    expect(matchesSearch(contract, 'stadtwerke')).toBe(true)
    expect(matchesSearch(contract, 'Strom und Gas')).toBe(true)
    expect(matchesSearch(contract, 'öko')).toBe(true)
    expect(matchesSearch(contract, 'st123456')).toBe(true)
    expect(matchesSearch(contract, '12345')).toBe(true)
    expect(matchesSearch(contract, '')).toBe(true)
    expect(matchesSearch(contract, 'versicherung')).toBe(false)
    expect(matchesSearch(contract, 'stadtwerke bank')).toBe(false)
  })
})
