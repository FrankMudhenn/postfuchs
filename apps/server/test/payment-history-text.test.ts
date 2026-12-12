import { describe, expect, it } from 'vitest'
import {
  paymentHistoryText,
  shortIban,
  type PaymentSnapshot,
} from '../src/payments/history-text.js'

const payment: PaymentSnapshot = {
  amountCents: 12050,
  principalCents: 10000,
  currency: 'EUR',
  recipient: 'Stadtwerke Musterstadt',
  iban: 'DE89370400440532013000',
  referenceText: 'Nur für die Überweisung',
  dueDate: '2026-12-15',
  invoiceNumber: 'RE-1',
}

describe('shortIban', () => {
  it.each([
    ['DE89370400440532013000', 'DE89 … 3000'],
    [' DE89 3704 0044 0532 0130 00 ', 'DE89 … 3000'],
    ['DE12 4567', '…4567'],
    ['DE12 34567', 'DE12 … 4567'],
    ['1234', '…234'],
    ['1', '…'],
    ['', '…'],
  ])('masks %s', (iban, expected) => {
    expect(shortIban(iban)).toBe(expected)
  })
})

describe('paymentHistoryText', () => {
  it('describes a new payment with due date and masked IBAN', () => {
    expect(paymentHistoryText.created(payment).text).toBe(
      'Zahlung von Hand angelegt: 120,50 € an „Stadtwerke Musterstadt“, fällig am 15.12.2026, IBAN DE89 … 3000.',
    )
  })

  it('omits missing details separately and together', () => {
    expect(paymentHistoryText.created({ ...payment, iban: null }).text).toBe(
      'Zahlung von Hand angelegt: 120,50 € an „Stadtwerke Musterstadt“, fällig am 15.12.2026.',
    )
    expect(paymentHistoryText.created({ ...payment, dueDate: null }).text).toBe(
      'Zahlung von Hand angelegt: 120,50 € an „Stadtwerke Musterstadt“, IBAN DE89 … 3000.',
    )
    expect(
      paymentHistoryText.created({ ...payment, dueDate: null, iban: ' \t ' })
        .text,
    ).toBe('Zahlung von Hand angelegt: 120,50 € an „Stadtwerke Musterstadt“.')
  })

  it('describes a removal by amount and recipient', () => {
    expect(paymentHistoryText.removed(payment).text).toBe(
      'Zahlung entfernt: 120,50 € an „Stadtwerke Musterstadt“.',
    )
  })

  it('lists every changed field in order with the currency of each amount', () => {
    const before = {
      ...payment,
      recipient: ' A\n GmbH ',
      dueDate: '2026-12-01',
    }
    const after = {
      amountCents: 9800,
      principalCents: 9000,
      currency: 'CHF',
      recipient: 'B GmbH',
      iban: 'DE12 0000 0000 0000 0045 67',
      referenceText: 'Neuer Verwendungszweck',
      dueDate: '2026-12-15',
      invoiceNumber: ' RE-2 ',
    }
    const recorded = paymentHistoryText.changed(before, after, [
      'iban',
      'amount',
    ])
    expect(recorded?.text).toBe(
      'Zahlung geändert: Betrag 120,50 € → 98,00 CHF; Hauptforderung 100,00 € → 90,00 CHF; Währung EUR → CHF; Empfänger „A GmbH“ → „B GmbH“; IBAN DE89 … 3000 → DE12 … 4567; Verwendungszweck geändert; fällig am 01.12.2026 → 15.12.2026; Rechnungsnummer RE-1 → RE-2.',
    )
    expect(recorded?.event).toEqual({
      event: 'payment-changed',
      params: {
        changes: [
          {
            field: 'amount',
            from: 12050,
            to: 9800,
            fromCurrency: 'EUR',
            toCurrency: 'CHF',
          },
          {
            field: 'principal_amount',
            from: 10000,
            to: 9000,
            fromCurrency: 'EUR',
            toCurrency: 'CHF',
          },
          { field: 'currency', from: 'EUR', to: 'CHF' },
          { field: 'recipient', from: 'A GmbH', to: 'B GmbH' },
          { field: 'iban', from: 'DE89 … 3000', to: 'DE12 … 4567' },
          { field: 'reference' },
          { field: 'due_date', from: '2026-12-01', to: '2026-12-15' },
          { field: 'invoice_number', from: 'RE-1', to: 'RE-2' },
        ],
        checked: [],
      },
    })
    expect(
      paymentHistoryText.changed(before, { ...after, currency: 'EUR' }, [])
        ?.text,
    ).toBe(
      'Zahlung geändert: Betrag 120,50 € → 98,00 €; Hauptforderung 100,00 € → 90,00 €; Empfänger „A GmbH“ → „B GmbH“; IBAN DE89 … 3000 → DE12 … 4567; Verwendungszweck geändert; fällig am 01.12.2026 → 15.12.2026; Rechnungsnummer RE-1 → RE-2.',
    )
  })

  it('shows where optional values were added or cleared', () => {
    const before = {
      ...payment,
      principalCents: null,
      iban: null,
      dueDate: null,
      invoiceNumber: ' ',
    }
    const after = { ...payment, principalCents: 9000 }
    expect(paymentHistoryText.changed(before, after, [])?.text).toBe(
      'Zahlung geändert: Hauptforderung leer → 90,00 €; IBAN leer → DE89 … 3000; fällig am ohne Datum → 15.12.2026; Rechnungsnummer leer → RE-1.',
    )
    expect(paymentHistoryText.changed(after, before, [])?.text).toBe(
      'Zahlung geändert: Hauptforderung 90,00 € → leer; IBAN DE89 … 3000 → leer; fällig am 15.12.2026 → ohne Datum; Rechnungsnummer RE-1 → leer.',
    )
  })

  it('shows an IBAN change even if the masked values look the same', () => {
    expect(
      paymentHistoryText.changed(
        payment,
        { ...payment, iban: 'DE89000000000000003000' },
        [],
      )?.text,
    ).toBe('Zahlung geändert: IBAN DE89 … 3000 → DE89 … 3000.')
  })

  it('lists unchanged fields that were confirmed after the changes', () => {
    const before = { ...payment, dueDate: '2026-12-01' }
    expect(
      paymentHistoryText.changed(before, { ...payment, amountCents: 9800 }, [
        'recipient',
        'amount',
      ])?.text,
    ).toBe(
      'Zahlung geändert: Betrag 120,50 € → 98,00 €; fällig am 01.12.2026 → 15.12.2026. Als geprüft markiert: Empfänger.',
    )
  })

  it('lists confirmations in field order and without duplicates when nothing changed', () => {
    expect(
      paymentHistoryText.changed(payment, payment, [
        'recipient',
        'amount',
        'amount',
      ])?.text,
    ).toBe('Zahlung geprüft: Betrag, Empfänger.')
    expect(
      paymentHistoryText.changed(payment, payment, [
        'due_date',
        'reference',
        'iban',
        'recipient',
        'currency',
        'principal_amount',
        'amount',
      ])?.text,
    ).toBe(
      'Zahlung geprüft: Betrag, Hauptforderung, Währung, Empfänger, IBAN, Verwendungszweck, Fälligkeit.',
    )
  })

  it('keeps the cents of a currency without minor units', () => {
    const yen = { ...payment, currency: 'JPY', amountCents: 1001 }
    expect(
      paymentHistoryText.changed(yen, { ...yen, amountCents: 1002 }, [])?.text,
    ).toBe('Zahlung geändert: Betrag 10,01 ¥ → 10,02 ¥.')
  })

  it('returns null without changes or confirmations', () => {
    expect(paymentHistoryText.changed(payment, payment, [])).toBeNull()
  })

  it('ignores spacing differences and treats blank text as missing', () => {
    expect(
      paymentHistoryText.changed(
        {
          ...payment,
          recipient: ' Stadtwerke\n  Musterstadt ',
          invoiceNumber: ' RE-1\t',
          referenceText: ' \n ',
        },
        {
          ...payment,
          iban: 'DE89 3704 0044 0532 0130 00',
          referenceText: null,
        },
        [],
      ),
    ).toBeNull()
  })
})
