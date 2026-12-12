import { afterEach, expect, it } from 'vitest'
import { setLanguage } from '@/lib/i18n'
import { filingRuleLabel } from './folders'

afterEach(async () => {
  await setLanguage('de')
})

it.each([
  ['de', 'sender', 'Wombat Pegelwerk', 'Absender: Wombat Pegelwerk'],
  ['en', 'sender', 'Wombat Pegelwerk', 'Sender: Wombat Pegelwerk'],
  ['de', 'contract', 'Otter Pegelschutz', 'Vertrag: Otter Pegelschutz'],
  ['en', 'contract', 'Otter Pegelschutz', 'Contract: Otter Pegelschutz'],
  ['de', 'documentType', 'rechnung', 'Briefart: Rechnung'],
  ['en', 'documentType', 'rechnung', 'Letter type: Invoice'],
] as const)(
  'names a %s rule of kind %s from its value',
  async (language, kind, value, expected) => {
    await setLanguage(language)
    expect(filingRuleLabel({ label: 'Serverbeschriftung', kind, value })).toBe(
      expected,
    )
  },
)

it.each(['de', 'en'] as const)(
  'keeps the server label in %s when kind or value is missing or unknown',
  async (language) => {
    await setLanguage(language)
    expect(
      filingRuleLabel({ label: 'Absender: Alt', kind: null, value: null }),
    ).toBe('Absender: Alt')
    expect(
      filingRuleLabel({ label: 'Absender: Alt', kind: 'sender', value: null }),
    ).toBe('Absender: Alt')
    expect(
      filingRuleLabel({
        label: 'Briefart: Unbekannt',
        kind: 'documentType',
        value: 'unbekannt',
      }),
    ).toBe('Briefart: Unbekannt')
  },
)
