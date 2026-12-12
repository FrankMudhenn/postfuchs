// The amount rules for a reminder after a payment (#35), with fixed values.
import { describe, expect, it } from 'vitest'
import {
  assessReminder,
  type RemainderPayment,
} from '../src/payments/remainder.js'

function payment(fields: Partial<RemainderPayment>): RemainderPayment {
  return {
    id: 1,
    caseId: 7,
    status: 'offen',
    amountCents: 12000,
    principalCents: 10000,
    currency: 'EUR',
    reminder: true,
    normalizedInvoice: 'RE1',
    remainderCents: null,
    remainderBasisCents: null,
    sureLetterDate: '2026-10-20',
    ...fields,
  }
}

const paidInvoice = payment({
  id: 2,
  status: 'bezahlt',
  amountCents: 10000,
  principalCents: null,
  reminder: false,
  sureLetterDate: '2026-10-01',
})

describe('assessReminder', () => {
  it('suggests 20 € for 120 € with principal 100 € after 100 € paid', () => {
    expect(assessReminder(payment({}), [paidInvoice])).toEqual({
      paid: [paidInvoice],
      invoiceNumberMatches: true,
      paidCents: 10000,
      suggestedRemainderCents: 2000,
      confirmationCurrent: false,
      payableCents: 12000,
    })
  })

  it('counts the confirmed 20 € only while it was confirmed for 120 €', () => {
    expect(
      assessReminder(
        payment({ remainderCents: 2000, remainderBasisCents: 12000 }),
        [paidInvoice],
      ),
    ).toMatchObject({ confirmationCurrent: true, payableCents: 2000 })
    // 130 € with principal 110 € after 110 € paid also leaves 20 €, but the
    // user confirmed 20 € of a reminder over 120 €.
    expect(
      assessReminder(
        payment({
          amountCents: 13000,
          principalCents: 11000,
          remainderCents: 2000,
          remainderBasisCents: 12000,
        }),
        [{ ...paidInvoice, amountCents: 11000 }],
      ),
    ).toMatchObject({
      suggestedRemainderCents: 2000,
      confirmationCurrent: false,
      payableCents: 13000,
    })
  })

  it('suggests nothing without principal, with another principal, or without a rest', () => {
    for (const fields of [
      { amountCents: 2000, principalCents: null },
      { amountCents: 7000, principalCents: 10000 },
      { amountCents: 10000, principalCents: 10000 },
    ])
      expect(assessReminder(payment(fields), [paidInvoice])).toMatchObject({
        paidCents: 10000,
        suggestedRemainderCents: null,
        payableCents: fields.amountCents,
      })
  })

  it('suggests nothing for a reminder without a matching invoice number after more than six months', () => {
    // changed by #121: a recent payment can give a suggestion without a matching number.
    for (const normalizedInvoice of ['', 'RE9'])
      expect(
        assessReminder(payment({ normalizedInvoice }), [
          { ...paidInvoice, sureLetterDate: '2025-10-01' },
        ]),
      ).toMatchObject({
        invoiceNumberMatches: false,
        paidCents: 10000,
        suggestedRemainderCents: null,
        payableCents: 12000,
      })
  })

  it('suggests nothing for a letter that is no reminder', () => {
    expect(
      assessReminder(payment({ reminder: false }), [paidInvoice]),
    ).toMatchObject({ paidCents: 10000, suggestedRemainderCents: null })
  })

  it('counts only paid payments of the same case in the same currency', () => {
    expect(
      assessReminder(payment({}), [
        { ...paidInvoice, currency: 'CHF' },
        { ...paidInvoice, id: 3, caseId: 8 },
        { ...paidInvoice, id: 4, status: 'nicht_zu_bezahlen' },
        { ...paidInvoice, id: 5, status: 'ersetzt' },
      ]),
    ).toEqual({
      paid: [],
      invoiceNumberMatches: false,
      paidCents: 0,
      suggestedRemainderCents: null,
      confirmationCurrent: false,
      payableCents: 12000,
    })
  })

  it('adds up what was paid, a paid reminder with its confirmed remainder', () => {
    const paidReminder = payment({
      id: 3,
      status: 'bezahlt',
      remainderCents: 2000,
      remainderBasisCents: 12000,
    })
    expect(
      assessReminder(payment({ amountCents: 13000 }), [
        paidInvoice,
        paidReminder,
      ]),
    ).toMatchObject({ paidCents: 12000, suggestedRemainderCents: null })
    expect(assessReminder(paidReminder, [paidInvoice])).toMatchObject({
      paid: [],
      payableCents: 2000,
    })
  })
})

describe('assessReminder without a matching invoice number', () => {
  const reminder = payment({
    normalizedInvoice: '',
    amountCents: 12500,
    principalCents: 12000,
  })
  const invoice = { ...paidInvoice, amountCents: 12000 }

  it('suggests 5 € after one recent paid invoice and counts it after confirmation', () => {
    expect(assessReminder(reminder, [invoice])).toMatchObject({
      suggestedRemainderCents: 500,
      invoiceNumberMatches: false,
      confirmationCurrent: false,
      payableCents: 12500,
    })
    expect(
      assessReminder(
        { ...reminder, remainderCents: 500, remainderBasisCents: 12500 },
        [invoice],
      ),
    ).toMatchObject({ confirmationCurrent: true, payableCents: 500 })
  })

  it('suggests nothing when the reminder names a different invoice number', () => {
    // Another number points to another invoice (#75): the hint alone.
    expect(
      assessReminder({ ...reminder, normalizedInvoice: 'RE9' }, [invoice]),
    ).toMatchObject({
      paidCents: 12000,
      suggestedRemainderCents: null,
      invoiceNumberMatches: false,
    })
  })

  // Acceptance criterion of #121; the sum of 240 € already differs from the
  // principal, the single-payment rule is probed by the 60 € + 60 € test.
  it('keeps both paid invoices in the assessment when each equals the principal', () => {
    const result = assessReminder(reminder, [
      {
        ...invoice,
        id: 3,
        normalizedInvoice: 'RE2',
        sureLetterDate: '2026-09-01',
      },
      invoice,
    ])
    expect(result.paid).toHaveLength(2)
    expect(result.suggestedRemainderCents).toBeNull()
  })

  it('requires a matching number when two paid invoices add up to the principal', () => {
    const invoices = [
      { ...invoice, amountCents: 6000 },
      { ...invoice, id: 3, amountCents: 6000, normalizedInvoice: 'RE2' },
    ]
    expect(
      assessReminder(reminder, invoices).suggestedRemainderCents,
    ).toBeNull()
    expect(
      assessReminder({ ...reminder, normalizedInvoice: 'RE2' }, invoices),
    ).toMatchObject({
      paidCents: 12000,
      suggestedRemainderCents: 500,
      invoiceNumberMatches: true,
    })
  })

  it('accepts a paid invoice from the previous year when the number matches', () => {
    const olderInvoice = { ...invoice, sureLetterDate: '2025-10-01' }
    expect(
      assessReminder(reminder, [olderInvoice]).suggestedRemainderCents,
    ).toBeNull()
    expect(
      assessReminder({ ...reminder, normalizedInvoice: 'RE1' }, [olderInvoice]),
    ).toMatchObject({
      suggestedRemainderCents: 500,
      invoiceNumberMatches: true,
    })
  })

  it.each([
    ['2026-04-30', '2026-10-30', 500],
    ['2026-04-30', '2026-10-31', null],
    ['2026-08-31', '2027-02-28', 500],
    ['2026-08-31', '2027-03-01', null],
    ['2026-10-01', '2026-10-01', 500],
    ['2026-10-01', '2026-09-30', null],
    ['2026-10-01', null, null],
    [null, '2026-10-20', null],
  ])(
    'with invoice date %s and reminder date %s suggests %s cents',
    (invoiceDate, reminderDate, suggestion) => {
      expect(
        assessReminder({ ...reminder, sureLetterDate: reminderDate }, [
          { ...invoice, sureLetterDate: invoiceDate },
        ]).suggestedRemainderCents,
      ).toBe(suggestion)
    },
  )

  it.each([
    ['another principal', { principalCents: 11000 }],
    ['no principal', { principalCents: null }],
    ['no remainder', { amountCents: 12000 }],
    ['a letter other than a reminder', { reminder: false }],
    ['a closed payment', { status: 'ersetzt' }],
  ] satisfies [string, Partial<RemainderPayment>][])(
    'suggests nothing for %s',
    (_scenario, fields) => {
      expect(
        assessReminder({ ...reminder, ...fields }, [invoice])
          .suggestedRemainderCents,
      ).toBeNull()
    },
  )

  it.each([
    ['another currency', { currency: 'USD' }],
    ['another case', { caseId: 8 }],
  ] satisfies [string, Partial<RemainderPayment>][])(
    'ignores a paid invoice in %s',
    (_scenario, fields) => {
      expect(
        assessReminder(reminder, [{ ...invoice, ...fields }]),
      ).toMatchObject({
        paid: [],
        suggestedRemainderCents: null,
      })
    },
  )

  it('still suggests 5 € when the case also has a paid invoice in another currency', () => {
    expect(
      assessReminder(reminder, [
        invoice,
        { ...invoice, id: 3, currency: 'USD' },
      ]).suggestedRemainderCents,
    ).toBe(500)
  })
})
