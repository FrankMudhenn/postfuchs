import { historyResponseSchema, type HistoryEvent } from '@postfuchs/shared'
import i18n from 'i18next'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { historyEventText } from './history-events'
import { setLanguage } from './i18n'

afterEach(async () => {
  vi.restoreAllMocks()
  await setLanguage('de')
  localStorage.clear()
})

const examples = [
  [
    { event: 'page-limit-released', params: { pages: 51 } },
    'Trotz 51 Seiten zur Verarbeitung freigegeben.',
    'Cleared for processing despite having 51 pages.',
  ],
  [
    {
      event: 'payment-deferred',
      params: {
        until: '2026-11-27',
        deadlineCleared: false,
        reason: 'Überweisung geplant.',
      },
    },
    'Zahlung zurückgestellt bis 27.11.2026. Grund: Überweisung geplant.',
    'Payment deferred until 27/11/2026. Reason: Überweisung geplant.',
  ],
  [
    {
      event: 'payment-deferred',
      params: {
        until: '2026-12-15',
        deadlineCleared: true,
        reason: 'Rückfrage beim Amt',
      },
    },
    'Zahlung zurückgestellt bis 15.12.2026 (Frist ist geklärt). Grund: Rückfrage beim Amt',
    'Payment deferred until 15/12/2026 (deadline settled). Reason: Rückfrage beim Amt',
  ],
  [
    {
      event: 'task-deferred',
      params: {
        until: '2026-12-20',
        deadlineCleared: true,
        reason: 'Verlängerung vereinbart',
      },
    },
    'Aufgabe zurückgestellt bis 20.12.2026 (Frist ist geklärt). Grund: Verlängerung vereinbart',
    'Task deferred until 20/12/2026 (deadline settled). Reason: Verlängerung vereinbart',
  ],
  [
    {
      event: 'payment-created',
      params: {
        amountCents: 12345,
        currency: 'EUR',
        recipient: 'Stadtwerke Musterstadt',
        dueDate: '2026-12-15',
        iban: 'DE89 … 3000',
      },
    },
    'Zahlung von Hand angelegt: 123,45 € an „Stadtwerke Musterstadt“, fällig am 15.12.2026, IBAN DE89 … 3000.',
    'Payment added by hand: €123.45 to “Stadtwerke Musterstadt”, due 15/12/2026, IBAN DE89 … 3000.',
  ],
  [
    {
      event: 'payment-changed',
      params: {
        changes: [
          {
            field: 'amount',
            from: 12345,
            to: 13050,
            fromCurrency: 'EUR',
            toCurrency: 'EUR',
          },
          {
            field: 'recipient',
            from: 'Stadtwerke Musterstadt',
            to: 'Wasserwerk Beispielstadt',
          },
          { field: 'due_date', from: '2026-12-15', to: '2026-12-22' },
        ],
        checked: [],
      },
    },
    'Zahlung geändert: Betrag 123,45 € → 130,50 €; Empfänger „Stadtwerke Musterstadt“ → „Wasserwerk Beispielstadt“; fällig am 15.12.2026 → 22.12.2026.',
    'Payment changed: amount €123.45 → €130.50; recipient “Stadtwerke Musterstadt” → “Wasserwerk Beispielstadt”; due date 15/12/2026 → 22/12/2026.',
  ],
  [
    {
      event: 'payment-changed',
      params: {
        changes: [
          { field: 'invoice_number', from: 'RE-2026-0815', to: 'R-99' },
        ],
        checked: [],
      },
    },
    'Zahlung geändert: Rechnungsnummer RE-2026-0815 → R-99.',
    'Payment changed: invoice number RE-2026-0815 → R-99.',
  ],
  [
    { event: 'payment-checked', params: { checked: ['amount', 'due_date'] } },
    'Zahlung geprüft: Betrag, Fälligkeit.',
    'Payment checked: amount, due date.',
  ],
  [
    {
      event: 'payment-removed',
      params: {
        amountCents: 13050,
        currency: 'EUR',
        recipient: 'Wasserwerk Beispielstadt',
      },
    },
    'Zahlung entfernt: 130,50 € an „Wasserwerk Beispielstadt“.',
    'Payment removed: €130.50 to “Wasserwerk Beispielstadt”.',
  ],
  [
    {
      event: 'transfer-paid',
      params: {
        transferId: 1,
        amountCents: 70000,
        currency: 'EUR',
        paidAt: '2026-11-20',
        note: 'Sammelüberweisung Gemeinde',
      },
    },
    'Sammelzahlung: Überweisung 1 über 700,00\u00a0€ am 20.11.2026. Notiz: Sammelüberweisung Gemeinde',
    'Combined payment: transfer 1 for €700.00 on 20/11/2026. Note: Sammelüberweisung Gemeinde',
  ],
  [
    {
      event: 'transfer-paid',
      params: {
        transferId: 2,
        amountCents: 3100,
        currency: 'EUR',
        paidAt: null,
        note: null,
      },
    },
    'Sammelzahlung: Überweisung 2 über 31,00\u00a0€ ohne Datum.',
    'Combined payment: transfer 2 for €31.00 (no date).',
  ],
  [
    { event: 'transfer-undone', params: { transferId: 1, reopenedAs: 'open' } },
    'Sammelzahlung rückgängig gemacht: Überweisung 1 entfernt, die Zahlung ist wieder offen.',
    'Combined payment undone: transfer 1 removed. The payment is open again.',
  ],
  [
    {
      event: 'transfer-undone',
      params: { transferId: 1, reopenedAs: 'replaced' },
    },
    'Sammelzahlung rückgängig gemacht: Überweisung 1 entfernt, die Zahlung ist ersetzt, weil ein neuerer Brief im Vorgang steht.',
    'Combined payment undone: transfer 1 removed. A newer letter replaces the payment.',
  ],
  [
    {
      event: 'transfer-payment-removed',
      params: { transferId: 1, reopenedAs: 'open' },
    },
    'Zahlung aus Überweisung 1 genommen, sie ist wieder offen.',
    'Payment removed from transfer 1. It is open again.',
  ],
  [
    {
      event: 'transfer-payment-removed',
      params: { transferId: 1, reopenedAs: 'backlog' },
    },
    'Zahlung aus Überweisung 1 genommen, sie zählt weiterhin zum Altbestand.',
    'Payment removed from transfer 1. It remains archived.',
  ],
  [
    {
      event: 'task-created',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-10',
      },
    },
    'Frist „Kündigung schicken“ (10.12.2026) angelegt.',
    'Deadline “Kündigung schicken” (10/12/2026) added.',
  ],
  [
    {
      event: 'task-changed',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        dateChange: { from: '2026-12-10', to: '2026-12-15' },
        fromBacklog: false,
      },
    },
    'Frist „Kündigung schicken“ (15.12.2026) geändert. Datum: 10.12.2026 → 15.12.2026.',
    'Deadline “Kündigung schicken” (15/12/2026) changed. Date: 10/12/2026 → 15/12/2026.',
  ],
  [
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        status: 'done',
      },
    },
    'Frist „Kündigung schicken“ (15.12.2026) erledigt.',
    'Deadline “Kündigung schicken” (15/12/2026) completed.',
  ],
  [
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        status: 'not-needed',
      },
    },
    'Frist „Kündigung schicken“ (15.12.2026) als „nicht nötig“ markiert.',
    'Deadline “Kündigung schicken” (15/12/2026) marked as not needed.',
  ],
  [
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
        status: 'reopened',
      },
    },
    'Frist „Kündigung schicken“ (15.12.2026) wieder geöffnet.',
    'Deadline “Kündigung schicken” (15/12/2026) reopened.',
  ],
  [
    {
      event: 'task-status',
      params: {
        taskKind: 'frist',
        title: 'Widerspruch einlegen',
        dueOn: '2024-04-01',
        status: 'from-backlog',
      },
    },
    'Frist „Widerspruch einlegen“ (01.04.2024) aus dem Altbestand geöffnet.',
    'Deadline “Widerspruch einlegen” (01/04/2024) opened from the archive.',
  ],
  [
    {
      event: 'task-deleted',
      params: {
        taskKind: 'frist',
        title: 'Kündigung schicken',
        dueOn: '2026-12-15',
      },
    },
    'Frist „Kündigung schicken“ (15.12.2026) gelöscht.',
    'Deadline “Kündigung schicken” (15/12/2026) deleted.',
  ],
  [
    {
      event: 'follow-up-status',
      params: { day: '2026-12-08', status: 'done' },
    },
    'Wiedervorlage vom 08.12.2026 erledigt.',
    'Follow-up for 08/12/2026 completed.',
  ],
  [
    { event: 'follow-up-deleted', params: { day: '2026-12-15' } },
    'Wiedervorlage vom 15.12.2026 entfernt.',
    'Follow-up for 15/12/2026 removed.',
  ],
  [
    {
      event: 'follow-up-moved',
      params: { from: '2026-12-01', to: '2026-12-08' },
    },
    'Wiedervorlage vom 01.12.2026 auf den 08.12.2026 verschoben.',
    'Follow-up moved from 01/12/2026 to 08/12/2026.',
  ],
] satisfies [HistoryEvent, string, string][]

it.each(
  examples.map(([event, german, english]) => ({
    name: event.event,
    event,
    german,
    english,
  })),
)('renders $name in German and English', async ({ event, german, english }) => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-DE', 'en-GB'])
  expect(historyEventText(event)).toBe(german)
  await setLanguage('en')
  expect(historyEventText(event)).toBe(english)
})

it('formats dates for the active regional preference', async () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['en-US'])
  await setLanguage('en')
  expect(
    historyEventText({
      event: 'follow-up-moved',
      params: { from: '2026-12-01', to: '2026-12-08' },
    }),
  ).toBe('Follow-up moved from 12/01/2026 to 12/08/2026.')
})

it('matches the German server wording with Austrian regional preferences', () => {
  vi.spyOn(navigator, 'languages', 'get').mockReturnValue(['de-AT'])
  expect(
    historyEventText({
      event: 'payment-removed',
      params: {
        amountCents: 13050,
        currency: 'EUR',
        recipient: 'Wasserwerk Beispielstadt',
      },
    }),
  ).toBe('Zahlung entfernt: 130,50 € an „Wasserwerk Beispielstadt“.')
})

it('returns null for an unknown task kind', () => {
  expect(
    historyEventText({
      event: 'task-created',
      params: { taskKind: 'unbekannt', title: 'Probe', dueOn: null },
    }),
  ).toBeNull()
})

it('returns null when a sentence part has no translation in the active language', async () => {
  await setLanguage('en')
  const getResource = i18n.getResource.bind(i18n)
  vi.spyOn(i18n, 'getResource').mockImplementation((...args) =>
    args[0] === 'en' &&
    args[1] === 'historyEvents' &&
    args[2] === 'field.amount'
      ? undefined
      : getResource(...args),
  )
  expect(
    historyEventText({
      event: 'payment-checked',
      params: { checked: ['amount'] },
    }),
  ).toBeNull()
})

it('returns null when the translation asks for an unavailable value', async () => {
  await setLanguage('en')
  const original = i18n.getResource(
    'en',
    'historyEvents',
    'page-limit-released',
  )
  onTestFinished(() => {
    i18n.addResource('en', 'historyEvents', 'page-limit-released', original)
  })
  i18n.addResource(
    'en',
    'historyEvents',
    'page-limit-released',
    'Cleared for {{missingValue}}.',
  )
  expect(
    historyEventText({
      event: 'page-limit-released',
      params: { pages: 51 },
    }),
  ).toBeNull()
})

describe('history answers of another version', () => {
  const letter = {
    id: 12,
    docType: 'rechnung',
    letterDate: '2026-11-01',
    receivedAt: '2026-11-02 08:00:00',
    fileName: 'rechnung.pdf',
    phone: null,
  }
  const entry = {
    id: 7,
    letter,
    kind: 'notiz',
    text: 'Zahlung zurückgestellt bis 15.12.2026. Grund: Rückfrage beim Amt',
    contactName: null,
    contactPhone: null,
    occurredAt: '2026-11-20T09:00:00.000Z',
    createdBy: 'Erika',
    updatedAt: null,
    updatedBy: null,
    followUp: null,
    relatedNoteId: null,
    relatedTaskId: null,
  }
  const answer = (entries: object[]) => ({
    entries,
    letters: [letter],
    defaultDocumentId: 12,
  })

  it.each([
    ['a masked IBAN', 'DE89 … 3000', true],
    ['a short masked value', '…4567', true],
    ['a full IBAN', 'DE89370400440532013000', false],
    ['a short unmasked IBAN', 'DE12 4567', false],
    ['an empty value', '', false],
  ])('reads a new payment with %s only if masked', (_case, iban, readable) => {
    const event = {
      event: 'payment-created',
      params: {
        amountCents: 500,
        currency: 'EUR',
        recipient: 'Quokka Versand GmbH',
        dueDate: null,
        iban,
      },
    }
    const parsed = historyResponseSchema.parse(answer([{ ...entry, event }]))
    expect(parsed.entries[0]!.event).toEqual(readable ? event : null)
  })

  it.each([
    [
      'a blank reason',
      {
        event: 'payment-deferred',
        params: { until: '2026-12-15', deadlineCleared: false, reason: ' ' },
      },
    ],
    [
      'an empty task title',
      {
        event: 'task-created',
        params: { taskKind: 'frist', title: '', dueOn: null },
      },
    ],
    [
      'an unreadable currency',
      {
        event: 'payment-changed',
        params: {
          changes: [{ field: 'currency', from: '??', to: '!!' }],
          checked: [],
        },
      },
    ],
    [
      'an empty currency',
      {
        event: 'payment-changed',
        params: {
          changes: [{ field: 'currency', from: '', to: 'EUR' }],
          checked: [],
        },
      },
    ],
  ])('shows the stored sentence for %s', (_case, event) => {
    const parsed = historyResponseSchema.parse(answer([{ ...entry, event }]))
    expect(parsed.entries[0]!.event).toBeNull()
  })

  it('reads a currency change between two currencies', () => {
    const event = {
      event: 'payment-changed',
      params: {
        changes: [{ field: 'currency', from: 'EUR', to: 'CHF' }],
        checked: [],
      },
    }
    const parsed = historyResponseSchema.parse(answer([{ ...entry, event }]))
    expect(parsed.entries[0]!.event).toEqual(event)
  })

  it('reads a changed IBAN only if both sides are masked', () => {
    const changed = (to: string) => ({
      event: 'payment-changed',
      params: {
        changes: [{ field: 'iban', from: 'DE89 … 3000', to }],
        checked: [],
      },
    })
    const parsed = historyResponseSchema.parse(
      answer([
        { ...entry, event: changed('…4567') },
        { ...entry, id: 8, event: changed('DE89370400440532013000') },
      ]),
    )
    expect(parsed.entries.map(({ event }) => event)).toEqual([
      changed('…4567'),
      null,
    ])
  })

  it('reads an answer without events from an older server', () => {
    const parsed = historyResponseSchema.parse(answer([entry]))
    expect(parsed.entries).toEqual([{ ...entry, event: null }])
  })

  it('keeps the history when a newer server sends an event it does not know', () => {
    const parsed = historyResponseSchema.parse(
      answer([
        { ...entry, event: { event: 'payment-split', params: { parts: 2 } } },
        {
          ...entry,
          id: 8,
          event: {
            event: 'payment-deferred',
            params: { until: '2026-12-15', deadlineCleared: 'ja', reason: '' },
          },
        },
      ]),
    )
    expect(parsed.entries.map(({ id, event }) => ({ id, event }))).toEqual([
      { id: 7, event: null },
      { id: 8, event: null },
    ])
  })
})

it('shows the stored sentence for a transfer without a currency', async () => {
  await setLanguage('de')
  expect(
    historyEventText({
      event: 'transfer-paid',
      params: {
        transferId: 1,
        amountCents: 70000,
        currency: '',
        paidAt: '2026-11-20',
        note: null,
      },
    }),
  ).toBeNull()
})
