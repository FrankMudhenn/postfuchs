import { expect, it } from 'vitest'
import { giroCodePayload } from './index.js'

const base = {
  recipient: 'Stadtwerke Musterstadt GmbH',
  iban: 'DE89370400440532013000',
  amountCents: 12845,
  currency: 'EUR',
  referenceText: 'RE-2026-0815 Kd 4711',
}

it('writes an EPC QR code (version 002, UTF-8) with name, IBAN, amount and reference', () => {
  // Field order from EPC069-12 "Quick Response Code: Guidelines to enable
  // data capture for the initiation of a SEPA credit transfer".
  expect(giroCodePayload(base)).toEqual({
    ok: true,
    payload:
      'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR128.45\n\n\nRE-2026-0815 Kd 4711',
  })
})

it('leaves out an empty reference and writes whole euros with cents', () => {
  expect(
    giroCodePayload({ ...base, amountCents: 500, referenceText: null }),
  ).toEqual({
    ok: true,
    payload:
      'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR5.00',
  })
})

it('removes spaces from the IBAN and keeps line breaks out of the fields', () => {
  const result = giroCodePayload({
    ...base,
    iban: 'DE89 3704 0044 0532 0130 00',
    recipient: 'Stadtwerke\nMusterstadt GmbH',
    referenceText: 'RE-2026-0815\nEUR999.99',
  })
  expect(result).toEqual({
    ok: true,
    payload:
      'BCD\n002\n1\nSCT\n\nStadtwerke Musterstadt GmbH\nDE89370400440532013000\nEUR128.45\n\n\nRE-2026-0815 EUR999.99',
  })
})

it.each([
  [{ currency: 'CHF' }, 'currency'],
  [{ iban: null }, 'iban'],
  [{ iban: 'DE89370400440532013001' }, 'iban'],
  [{ amountCents: 0 }, 'amount'],
  [{ amountCents: 100_000_000_000 }, 'amount'],
  [{ recipient: '  ' }, 'recipient'],
  [{ recipient: 'A'.repeat(71) }, 'recipient'],
  [{ referenceText: 'B'.repeat(141) }, 'reference'],
])('refuses %o instead of shortening (%s)', (change, reason) => {
  expect(giroCodePayload({ ...base, ...change })).toEqual({ ok: false, reason })
})

it('accepts the longest name and reference the guidelines allow', () => {
  // 70 + 140 ASCII characters: 267 bytes in all, within the 331 bytes.
  const result = giroCodePayload({
    ...base,
    recipient: 'A'.repeat(70),
    referenceText: 'B'.repeat(140),
    amountCents: 99_999_999_999,
  })
  expect(result.ok && result.payload.split('\n')).toEqual([
    'BCD',
    '002',
    '1',
    'SCT',
    '',
    'A'.repeat(70),
    'DE89370400440532013000',
    'EUR999999999.99',
    '',
    '',
    'B'.repeat(140),
  ])
})

it('refuses a code over 331 bytes, counting umlauts as two bytes (EPC069-12)', () => {
  // 68 umlauts (136 bytes) and 140 characters: 333 bytes.
  expect(
    giroCodePayload({
      ...base,
      recipient: 'Ä'.repeat(68),
      referenceText: 'B'.repeat(140),
      amountCents: 99_999_999_999,
    }),
  ).toEqual({ ok: false, reason: 'length' })
  // 67 umlauts (134 bytes) and 140 characters: exactly 331 bytes.
  expect(
    giroCodePayload({
      ...base,
      recipient: 'Ä'.repeat(67),
      referenceText: 'B'.repeat(140),
      amountCents: 99_999_999_999,
    }).ok,
  ).toBe(true)
})
