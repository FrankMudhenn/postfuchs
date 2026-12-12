import {
  singleLine,
  type HistoryEvent,
  type PaymentUserField,
} from '@postfuchs/shared'
import { formatCents, formatDay } from './history-format.js'

export type PaymentSnapshot = {
  amountCents: number
  principalCents: number | null
  currency: string
  recipient: string
  iban: string | null
  referenceText: string | null
  dueDate: string | null
  invoiceNumber: string | null
}

/** Text as the form shows it: a single, trimmed line, or null if empty. */
export function shownText(value: string | null): string | null {
  return value === null ? null : singleLine(value) || null
}

function compactIban(iban: string | null) {
  return iban?.replace(/\s/gu, '') ?? ''
}

export function shortIban(iban: string): string {
  const compact = compactIban(iban)
  if (compact.length >= 9)
    return `${compact.slice(0, 4)} … ${compact.slice(-4)}`
  // Mask at least one character, even for a malformed, very short value.
  return `…${compact.slice(Math.max(1, compact.length - 4))}`
}

// Always with cents, as stored: the text stays as written, and a currency
// without minor units (e.g. JPY) must not show two amounts alike.
const amount = (cents: number | null, currency: string) =>
  cents === null
    ? 'leer'
    : formatCents(cents, currency, 2).replace(/\u00a0/gu, ' ')
const recipient = (text: string | null) =>
  text === null ? 'leer' : `„${text}“`
const day = (date: string | null) =>
  date === null ? 'ohne Datum' : formatDay(date)

type PaymentChange = Extract<
  HistoryEvent,
  { event: 'payment-changed' }
>['params']['changes'][number]
export type PaymentHistory = { text: string; event: HistoryEvent }

const fieldLabels = {
  amount: 'Betrag',
  principal_amount: 'Hauptforderung',
  currency: 'Währung',
  recipient: 'Empfänger',
  iban: 'IBAN',
  reference: 'Verwendungszweck',
  due_date: 'Fälligkeit',
} satisfies Record<PaymentUserField, string>

export const paymentHistoryText = {
  created(p: PaymentSnapshot): PaymentHistory {
    const dueDate = shownText(p.dueDate)
    const compact = compactIban(p.iban)
    const iban = compact === '' ? null : shortIban(compact)
    const payee = shownText(p.recipient)
    const due = dueDate === null ? '' : `, fällig am ${formatDay(dueDate)}`
    const bank = iban === null ? '' : `, IBAN ${iban}`
    return {
      text: `Zahlung von Hand angelegt: ${amount(p.amountCents, p.currency)} an ${recipient(payee)}${due}${bank}.`,
      event: {
        event: 'payment-created',
        params: {
          amountCents: p.amountCents,
          currency: p.currency,
          recipient: payee,
          dueDate,
          iban,
        },
      },
    }
  },

  /** Null when no field changed or was confirmed. */
  changed(
    before: PaymentSnapshot,
    after: PaymentSnapshot,
    confirmed: readonly PaymentUserField[],
  ): PaymentHistory | null {
    const changes: PaymentChange[] = []
    const descriptions: string[] = []
    const checked: PaymentUserField[] = []
    const beforeCurrency = shownText(before.currency)?.toUpperCase() ?? ''
    const afterCurrency = shownText(after.currency)?.toUpperCase() ?? ''

    function record<T extends PaymentChange>(
      change: T,
      describe: (values: T) => string,
      changed = 'from' in change && change.from !== change.to,
    ) {
      if (changed) {
        changes.push(change)
        descriptions.push(describe(change))
      } else if (
        change.field !== 'invoice_number' &&
        confirmed.includes(change.field)
      )
        checked.push(change.field)
    }

    record(
      {
        field: 'amount',
        from: before.amountCents,
        to: after.amountCents,
        fromCurrency: beforeCurrency,
        toCurrency: afterCurrency,
      },
      ({ from, to }) =>
        `Betrag ${amount(from, beforeCurrency)} → ${amount(to, afterCurrency)}`,
    )
    record(
      {
        field: 'principal_amount',
        from: before.principalCents,
        to: after.principalCents,
        fromCurrency: beforeCurrency,
        toCurrency: afterCurrency,
      },
      ({ from, to }) =>
        `Hauptforderung ${amount(from, beforeCurrency)} → ${amount(to, afterCurrency)}`,
    )
    record(
      { field: 'currency', from: beforeCurrency, to: afterCurrency },
      ({ from, to }) => `Währung ${from} → ${to}`,
    )
    record(
      {
        field: 'recipient',
        from: shownText(before.recipient),
        to: shownText(after.recipient),
      },
      ({ from, to }) => `Empfänger ${recipient(from)} → ${recipient(to)}`,
    )
    const beforeIban = compactIban(before.iban)
    const afterIban = compactIban(after.iban)
    record(
      {
        field: 'iban',
        from: beforeIban ? shortIban(beforeIban) : null,
        to: afterIban ? shortIban(afterIban) : null,
      },
      ({ from, to }) => `IBAN ${from ?? 'leer'} → ${to ?? 'leer'}`,
      beforeIban !== afterIban,
    )
    record(
      { field: 'reference' },
      () => 'Verwendungszweck geändert',
      shownText(before.referenceText) !== shownText(after.referenceText),
    )
    record(
      {
        field: 'due_date',
        from: shownText(before.dueDate),
        to: shownText(after.dueDate),
      },
      ({ from, to }) => `fällig am ${day(from)} → ${day(to)}`,
    )
    record(
      {
        field: 'invoice_number',
        from: shownText(before.invoiceNumber),
        to: shownText(after.invoiceNumber),
      },
      ({ from, to }) => `Rechnungsnummer ${from ?? 'leer'} → ${to ?? 'leer'}`,
    )

    const labels = checked.map((field) => fieldLabels[field]).join(', ')
    if (changes.length === 0)
      return checked.length === 0
        ? null
        : {
            text: `Zahlung geprüft: ${labels}.`,
            event: { event: 'payment-checked', params: { checked } },
          }

    const text = `Zahlung geändert: ${descriptions.join('; ')}.`
    return {
      text:
        checked.length === 0
          ? text
          : `${text} Als geprüft markiert: ${labels}.`,
      event: { event: 'payment-changed', params: { changes, checked } },
    }
  },

  removed(p: PaymentSnapshot): PaymentHistory {
    const payee = shownText(p.recipient)
    return {
      text: `Zahlung entfernt: ${amount(p.amountCents, p.currency)} an ${recipient(payee)}.`,
      event: {
        event: 'payment-removed',
        params: {
          amountCents: p.amountCents,
          currency: p.currency,
          recipient: payee,
        },
      },
    }
  },
}
