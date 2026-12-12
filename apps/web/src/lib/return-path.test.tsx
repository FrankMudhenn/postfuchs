import { expect, it } from 'vitest'
import {
  filingPath,
  fromFiling,
  fromLetter,
  fromPage,
  letterBackLink,
  paymentBackLink,
  returningLetter,
} from './return-path'

it('leads back to the letter with the filters of the filing', () => {
  expect(paymentBackLink(fromLetter(12, 'absender=3&typ=rechnung'))).toEqual({
    to: '/ablage/12',
    state: { returnTo: 'absender=3&typ=rechnung' },
    label: 'Zurück zum Brief',
  })
  // A letter opened without filters still leads back to it.
  expect(paymentBackLink(fromLetter(12, undefined))).toEqual({
    to: '/ablage/12',
    state: { returnTo: '' },
    label: 'Zurück zum Brief',
  })
})

it('leads back to the filing with its filters and the letter to show', () => {
  expect(paymentBackLink(fromFiling('jahr=2026', 7))).toEqual({
    to: '/ablage?jahr=2026',
    state: { letterId: 7 },
    label: 'Zurück zur Ablage',
  })
  expect(paymentBackLink(fromFiling('', 7))).toEqual({
    to: '/ablage',
    state: { letterId: 7 },
    label: 'Zurück zur Ablage',
  })
})

it('ignores broken or foreign history state', () => {
  for (const state of [
    null,
    undefined,
    'x',
    {},
    { origin: null },
    { origin: { letterId: '12', returnTo: '' } },
    { origin: { letterId: 0, returnTo: '' } },
    { origin: { letterId: -3, filing: '' } },
    { origin: { letterId: 1.5, filing: '' } },
    { origin: { letterId: 12 } },
    { origin: { letterId: 12, returnTo: 5 } },
    { origin: { letterId: 12, filing: ['a'] } },
  ])
    expect(paymentBackLink(state)).toBeUndefined()
})

it('names the letter to bring back into view, only for a valid id', () => {
  expect(returningLetter({ letterId: 7 })).toBe(7)
  for (const state of [null, {}, { letterId: '7' }, { letterId: 0 }])
    expect(returningLetter(state)).toBeUndefined()
})

it('leads back from a payment to the contract or sender page it was opened from', () => {
  expect(paymentBackLink(fromPage({ contractId: 4 }))).toEqual({
    to: '/vertraege/4',
    state: undefined,
    label: 'Zurück zum Vertrag',
  })
  expect(paymentBackLink(fromPage({ senderId: 9 }))).toEqual({
    to: '/absender/9',
    state: undefined,
    label: 'Zurück zum Absender',
  })
})

it('leads back from a letter or task to the page it was opened from', () => {
  expect(letterBackLink(fromPage({ contractId: 4 }).returnTo)).toEqual({
    to: '/vertraege/4',
    label: 'Zurück zum Vertrag',
  })
  expect(letterBackLink(fromPage({ senderId: 9 }).returnTo)).toEqual({
    to: '/absender/9',
    label: 'Zurück zum Absender',
  })
  expect(letterBackLink('jahr=2026')).toEqual({
    to: '/ablage?jahr=2026',
    label: 'Zurück zur Ablage',
  })
  expect(letterBackLink(undefined)).toEqual({
    to: '/ablage',
    label: 'Zurück zur Ablage',
  })
})

it('keeps the contract page through letter, payment and back to the letter', () => {
  const back = paymentBackLink(fromLetter(12, { contractId: 4 }))
  expect(back).toEqual({
    to: '/ablage/12',
    state: { returnTo: { contractId: 4 } },
    label: 'Zurück zum Brief',
  })
  expect(letterBackLink(back?.state?.returnTo)).toEqual({
    to: '/vertraege/4',
    label: 'Zurück zum Vertrag',
  })
})

it('moves a letter opened from a contract to the trash back to the filing', () => {
  expect(filingPath({ contractId: 4 })).toBe('/ablage')
  expect(filingPath('jahr=2026')).toBe('/ablage?jahr=2026')
})

it('never leads outside the app from foreign history state', () => {
  for (const returnTo of [
    { contractId: '//example.com' },
    { contractId: 'https://example.com/' },
    { senderId: 0 },
    { senderId: -2 },
    { senderId: 1.5 },
    { to: 'https://example.com/' },
    ['/vertraege/4'],
    'https://example.com/',
  ]) {
    const back = letterBackLink(returnTo)
    expect(back.label).toBe('Zurück zur Ablage')
    expect(back.to.startsWith('/ablage')).toBe(true)
  }
  for (const page of [
    { contractId: '//example.com' },
    { senderId: 0 },
    { to: 'https://example.com/' },
    '/vertraege/4',
  ])
    expect(paymentBackLink({ origin: { page } })).toBeUndefined()
  // Extra fields from the history are dropped on the way to the payment.
  expect(fromLetter(12, { contractId: 4, to: 'https://example.com/' })).toEqual(
    { origin: { letterId: 12, returnTo: { contractId: 4 } } },
  )
  expect(fromLetter(12, { to: 'https://example.com/' })).toEqual({
    origin: { letterId: 12, returnTo: '' },
  })
})
