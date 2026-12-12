import { describe, expect, it } from 'vitest'
import { onePayee, parseAmount } from './transfers'

describe('parseAmount', () => {
  it.each([
    ['700', 70000],
    ['700,5', 70050],
    ['700,00', 70000],
    ['1.234,56', 123456],
    [' 12,30 € ', 1230],
    ['999.999.999,99', 99999999999],
    ['', null],
    ['0', null],
    ['0,00', null],
    ['12,345', null],
    ['abc', null],
    ['-5', null],
    ['1.23,00', null],
    ['1.000.000.000,00', null],
  ])('parses %j as %j cents', (input, expected) => {
    expect(parseAmount(input)).toBe(expected)
  })
})

describe('onePayee', () => {
  const first = {
    letterSenderId: 7,
    claimOwnerId: 7,
    currency: 'EUR',
    iban: 'DE02120300000000202051',
  }

  it('allows the same sender, currency and account, including missing accounts', () => {
    expect(onePayee([first])).toBe(true)
    expect(
      onePayee([first, { ...first, iban: null }, { ...first, iban: '' }]),
    ).toBe(true)
    expect(
      onePayee([
        { ...first, iban: null },
        { ...first, iban: '' },
      ]),
    ).toBe(true)
  })

  it('rejects missing senders, mixed senders, currencies and accounts', () => {
    expect(onePayee([])).toBe(false)
    // A letter without its own sender: a sender only from its case is no
    // proof of the payee.
    expect(onePayee([{ ...first, letterSenderId: null }])).toBe(false)
    expect(onePayee([first, { ...first, letterSenderId: null }])).toBe(false)
    expect(onePayee([first, { ...first, letterSenderId: 8 }])).toBe(false)
    expect(onePayee([first, { ...first, currency: 'CHF' }])).toBe(false)
    // A collector writing for two creditors (#19): two owners of the claims.
    expect(onePayee([first, { ...first, claimOwnerId: 9 }])).toBe(false)
    expect(
      onePayee([first, { ...first, iban: 'DE89370400440532013000' }]),
    ).toBe(false)
  })
})
