import { expect, it } from 'vitest'
import { isValidIban, normalizeIban } from './index.js'

it.each([
  'DE89370400440532013000',
  'DE89 3704 0044 0532 0130 00',
  'GB82WEST12345698765432',
  'AT611904300234573201',
  'CH9300762011623852957',
  'TR330006100519786457841326',
  'UA213223130000026007233566001',
])('accepts public IBAN %s', (iban) => {
  expect(isValidIban(iban)).toBe(true)
})

it.each([
  'DE89370400440532013001',
  'DE8937040044053201300',
  'XX89370400440532013000',
  '',
  'DE89 3704 0044 0532 0130 0O',
  'AT611904300234573201\n',
])('rejects invalid IBAN %s', (iban) => {
  expect(isValidIban(iban)).toBe(false)
})

it('accepts an IBAN with non-breaking spaces from PDF text', () => {
  expect(
    isValidIban('DE89\u00a03704\u00a00044\u00a00532\u00a00130\u00a000'),
  ).toBe(true)
})

it('normalizes case and permitted separators', () => {
  expect(normalizeIban('gb82-wEsT.1234\t5698 7654 32')).toBe(
    'GB82WEST12345698765432',
  )
})

// Computed independently (ISO 13616: 98 - remainder); 00, 01 and 99 differ
// from 97, 98 and 02 by 97, so the remainder test alone cannot tell them apart.
it.each([
  ['DE98370400441000000008', 'DE01370400441000000008'],
  ['DE97370400441000000026', 'DE00370400441000000026'],
  ['DE02370400441000000087', 'DE99370400441000000087'],
])('accepts %s but not the check digits %s', (valid, invalid) => {
  expect(isValidIban(valid)).toBe(true)
  expect(isValidIban(invalid)).toBe(false)
})
