// The rules for putting something off (#88), with fixed days from the issue:
// back on the chosen day, back three days before an earlier due date, a
// settled deadline holds until the chosen day, and a newer letter ends it.
import { describe, expect, it } from 'vitest'
import { addMonths } from '../src/calendar.js'
import { deferralOutcome, returnDay } from '../src/deferral.js'

process.env.TZ = 'Europe/Berlin'

const putOff = {
  until: '2026-12-01',
  deadlineCleared: false,
  // 2026-11-22 12:00 in Germany.
  deferredAt: '2026-11-22 11:00:00.000',
}

describe('returnDay', () => {
  it('is the chosen day without a due date or with a later one', () => {
    expect(returnDay(putOff, null)).toBe('2026-12-01')
    expect(returnDay(putOff, '2026-12-31')).toBe('2026-12-01')
    // Three days before 2026-12-04 is exactly the chosen day.
    expect(returnDay(putOff, '2026-12-04')).toBe('2026-12-01')
  })

  it('is three calendar days before an earlier due date', () => {
    expect(returnDay(putOff, '2026-12-03')).toBe('2026-11-30')
    expect(
      returnDay({ until: '2027-01-15', deadlineCleared: false }, '2026-12-10'),
    ).toBe('2026-12-07')
    // Across a month end and a year end.
    expect(
      returnDay({ until: '2027-02-01', deadlineCleared: false }, '2027-01-02'),
    ).toBe('2026-12-30')
    expect(
      returnDay({ until: '2027-04-01', deadlineCleared: false }, '2027-03-02'),
    ).toBe('2027-02-27')
  })

  it('stays the chosen day once the deadline is settled', () => {
    expect(
      returnDay({ until: '2027-01-15', deadlineCleared: true }, '2026-12-10'),
    ).toBe('2027-01-15')
  })
})

describe('deferralOutcome', () => {
  it('is put off until the chosen day, then back', () => {
    expect(deferralOutcome(putOff, null, [], '2026-11-30')).toEqual({
      returnsOn: '2026-12-01',
      state: 'zurueckgestellt',
      newLetter: null,
    })
    expect(deferralOutcome(putOff, null, [], '2026-12-01')).toEqual({
      returnsOn: '2026-12-01',
      state: 'abgelaufen',
      newLetter: null,
    })
  })

  it('comes back three days before the deadline, saying why, until the chosen day', () => {
    const later = { ...putOff, until: '2027-01-15' }
    expect(deferralOutcome(later, '2026-12-10', [], '2026-12-06').state).toBe(
      'zurueckgestellt',
    )
    expect(deferralOutcome(later, '2026-12-10', [], '2026-12-07')).toEqual({
      returnsOn: '2026-12-07',
      state: 'frist',
      newLetter: null,
    })
    expect(deferralOutcome(later, '2026-12-10', [], '2027-01-15').state).toBe(
      'abgelaufen',
    )
  })

  it('holds past the due date when the deadline is settled', () => {
    const settled = { ...putOff, until: '2027-01-15', deadlineCleared: true }
    expect(deferralOutcome(settled, '2026-12-10', [], '2026-12-07').state).toBe(
      'zurueckgestellt',
    )
    expect(deferralOutcome(settled, '2026-12-10', [], '2027-01-14').state).toBe(
      'zurueckgestellt',
    )
    expect(deferralOutcome(settled, '2026-12-10', [], '2027-01-15').state).toBe(
      'abgelaufen',
    )
  })

  it('ends at once with a letter known after it was put off', () => {
    const letters = [
      // Known before: the payment's own letter.
      { documentId: 1, knownSince: '2026-11-20 08:00:00' },
      { documentId: 3, knownSince: '2026-11-26T09:30:00.000Z' },
      { documentId: 2, knownSince: '2026-11-25 07:00:00' },
    ]
    expect(deferralOutcome(putOff, null, letters, '2026-11-27')).toEqual({
      returnsOn: '2026-12-01',
      state: 'neuer-brief',
      newLetter: { documentId: 2, knownSince: '2026-11-25 07:00:00' },
    })
    // Also when the deadline is settled.
    expect(
      deferralOutcome(
        { ...putOff, deadlineCleared: true },
        '2026-11-23',
        letters,
        '2026-11-27',
      ).state,
    ).toBe('neuer-brief')
  })

  it('compares points in time, not days: a letter of the same day before it was put off is no news', () => {
    expect(
      deferralOutcome(
        putOff,
        null,
        [{ documentId: 4, knownSince: '2026-11-22 10:59:59' }],
        '2026-11-23',
      ).state,
    ).toBe('zurueckgestellt')
    expect(
      deferralOutcome(
        putOff,
        null,
        [{ documentId: 4, knownSince: '2026-11-22 11:00:01' }],
        '2026-11-23',
      ).state,
    ).toBe('neuer-brief')
  })

  it('ignores a letter that came once it was back anyway', () => {
    // Chosen 15 December, due 4 December: back on 1 December.
    const early = { ...putOff, until: '2026-12-15' }
    // 2026-11-30 23:30 UTC is already 1 December in Germany, the day it came back.
    expect(
      deferralOutcome(
        early,
        '2026-12-04',
        [{ documentId: 5, knownSince: '2026-11-30 23:30:00' }],
        '2026-12-02',
      ).state,
    ).toBe('frist')
    // 22:59 UTC is still 30 November in Germany.
    expect(
      deferralOutcome(
        early,
        '2026-12-04',
        [{ documentId: 5, knownSince: '2026-11-30 22:59:00' }],
        '2026-12-02',
      ).state,
    ).toBe('neuer-brief')
  })

  it('tells why it came back only until the chosen day', () => {
    const letters = [{ documentId: 6, knownSince: '2026-11-25 07:00:00' }]
    expect(deferralOutcome(putOff, null, letters, '2026-11-30').state).toBe(
      'neuer-brief',
    )
    expect(deferralOutcome(putOff, null, letters, '2026-12-01')).toEqual({
      returnsOn: '2026-12-01',
      state: 'abgelaufen',
      newLetter: null,
    })
    const later = { ...putOff, until: '2027-01-15' }
    expect(deferralOutcome(later, '2026-12-10', [], '2027-01-14').state).toBe(
      'frist',
    )
    expect(deferralOutcome(later, '2026-12-10', [], '2027-01-15').state).toBe(
      'abgelaufen',
    )
  })

  it('counts a letter whose time cannot be read as news', () => {
    expect(
      deferralOutcome(
        putOff,
        null,
        [{ documentId: 7, knownSince: 'unbekannt' }],
        '2026-11-23',
      ).state,
    ).toBe('neuer-brief')
  })
})

describe('addMonths', () => {
  it('keeps the day, or takes the last day of a shorter month', () => {
    expect(addMonths('2026-11-22', 1)).toBe('2026-12-22')
    expect(addMonths('2026-12-15', 1)).toBe('2027-01-15')
    expect(addMonths('2026-01-31', 1)).toBe('2026-02-28')
    expect(addMonths('2028-01-31', 1)).toBe('2028-02-29')
    expect(addMonths('2026-03-31', 1)).toBe('2026-04-30')
  })
})
