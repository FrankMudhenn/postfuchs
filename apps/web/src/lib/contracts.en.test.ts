import type { ContractSummary } from '@postfuchs/shared'
import { afterEach, expect, it } from 'vitest'
import { matchesSearch } from '@/lib/contracts'
import { setLanguage } from '@/lib/i18n'

afterEach(async () => {
  localStorage.clear()
  await setLanguage('de')
})

const contract: ContractSummary = {
  id: 1,
  category: 'versicherung',
  title: null,
  provider: { id: 1, name: 'Example Mutual' },
  contractNumber: 'EX-1',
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

it('finds a contract by its category in English and in German', async () => {
  await setLanguage('en')
  expect(matchesSearch(contract, 'insurance')).toBe(true)
  expect(matchesSearch(contract, 'Versicherung')).toBe(true)
  expect(matchesSearch(contract, 'energy')).toBe(false)
  expect(matchesSearch(contract, 'Energie')).toBe(false)
})
