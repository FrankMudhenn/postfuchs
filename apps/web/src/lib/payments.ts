import {
  defaultPaymentSort,
  paymentChangeResponseSchema,
  paymentDeferChoicesSchema,
  paymentDeferResponseSchema,
  paymentDeferSchema,
  paymentDetailSchema,
  paymentListResponseSchema,
  paymentOpenLegacySchema,
  paymentSettleResponseSchema,
  paymentSorts,
  type CrossedReminderHint,
  type CurrencyTotal,
  type PaidInCase,
  type PaymentCreate,
  type PaymentDefer,
  type PaymentDeferral,
  type PaymentField,
  type PaymentListItem,
  type PaymentOpenLegacy,
  type PaymentRemove,
  type PaymentReopen,
  type PaymentSettle,
  type PaymentSort,
  type PaymentStatus,
  type PaymentUndefer,
  type PaymentUpdate,
  type SettledPaymentRef,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { ApiError, apiFetch, isGoneOrChanged, parseResponse } from '@/lib/api'
import { contractsKey } from '@/lib/contracts'
import {
  documentsKey,
  formatDate,
  formatReceived,
  historyKey,
} from '@/lib/documents'
import { formatLocale } from '@/lib/i18n'

export const paymentsKey = ['payments'] as const
export const transfersKey = ['transfers'] as const

/** A sender inherited from a case cannot vouch for the letter's account. */
export function ibanWithoutSender(payment: PaymentListItem) {
  return (
    payment.status === 'offen' &&
    payment.iban !== null &&
    payment.letterSenderId === null
  )
}

/** Filter names as they appear in the page address. */
export const paymentFilterKeys = ['ansicht', 'absender', 'von', 'bis'] as const

export function paymentListParams(search: URLSearchParams) {
  const params = new URLSearchParams()
  for (const key of paymentFilterKeys) {
    const value = search.get(key)?.trim()
    if (value) params.set(key, value)
  }
  return params
}

export const paymentSortLabels: Record<PaymentSort, string> = {
  get 'frist-auf'() {
    return i18n.t('payments:sort.deadlineAscending')
  },
  get 'frist-ab'() {
    return i18n.t('payments:sort.deadlineDescending')
  },
  get 'briefdatum-ab'() {
    return i18n.t('payments:sort.letterDateDescending')
  },
  get 'briefdatum-auf'() {
    return i18n.t('payments:sort.letterDateAscending')
  },
}

/** Where this device remembers the chosen order of the to-do list. */
const sortStorageKey = 'postfuchs.zu-erledigen.sortierung'

/** The order chosen on this device, or the default (by due date). */
export function storedPaymentSort(): PaymentSort {
  try {
    const value = localStorage.getItem(sortStorageKey)
    return paymentSorts.find((sort) => sort === value) ?? defaultPaymentSort
  } catch {
    // Storage may be blocked (private window); the default still works.
    return defaultPaymentSort
  }
}

export function storePaymentSort(sort: PaymentSort) {
  try {
    localStorage.setItem(sortStorageKey, sort)
  } catch {
    // Not remembered, but the list still uses the order now.
  }
}

export function paymentListQuery(client: QueryClient, filters: string) {
  return queryOptions({
    queryKey: [...paymentsKey, 'list', filters],
    // The server recomputes due dates and returns deferred payments by its
    // local day. New letters should also appear while this list stays open.
    refetchInterval: 60_000,
    queryFn: async ({ signal }) =>
      parseResponse(
        paymentListResponseSchema,
        await apiFetch(client, `/api/payments${filters ? `?${filters}` : ''}`, {
          signal,
        }),
      ),
  })
}

export function paymentQuery(client: QueryClient, id: number) {
  return queryOptions({
    queryKey: [...paymentsKey, 'detail', id],
    // Do not trust a cached IBAN approval when opening a payment.
    refetchOnMount: 'always',
    queryFn: async ({ signal }) =>
      parseResponse(
        paymentDetailSchema,
        await apiFetch(client, `/api/payments/${id}`, { signal }),
      ),
  })
}

export function deferChoicesQuery(client: QueryClient) {
  return queryOptions({
    queryKey: [...paymentsKey, 'defer-choices'],
    staleTime: 0,
    queryFn: async ({ signal }) =>
      parseResponse(
        paymentDeferChoicesSchema,
        await apiFetch(client, '/api/payments/defer-choices', { signal }),
      ),
  })
}

export function refreshPayments(
  client: QueryClient,
  {
    removedPaymentId,
    removedTransferId,
  }: {
    removedPaymentId?: number
    removedTransferId?: number
  } = {},
) {
  const payments = client.invalidateQueries({
    queryKey: paymentsKey,
    predicate: ({ queryKey }) =>
      queryKey[1] !== 'detail' || queryKey[2] !== removedPaymentId,
  })
  // Case status shows in the filing and on letters.
  const documents = client.invalidateQueries({ queryKey: documentsKey })
  // Contracts list and show their open payments.
  void client.invalidateQueries({ queryKey: contractsKey })
  // Settling, assigning and undoing write to the letters' history (#93).
  // A removed payment has no history any more (#118).
  void client.invalidateQueries({
    queryKey: historyKey,
    predicate: ({ queryKey }) => {
      const scope = queryKey[1]
      return (
        removedPaymentId === undefined ||
        typeof scope !== 'object' ||
        scope === null ||
        !('paymentId' in scope) ||
        scope.paymentId !== removedPaymentId
      )
    },
  })
  void client.invalidateQueries({
    queryKey: transfersKey,
    predicate: ({ queryKey }) =>
      removedTransferId === undefined ||
      queryKey[1] !== 'detail' ||
      queryKey[2] !== removedTransferId,
  })
  void client.invalidateQueries({ queryKey: ['senders'] })
  return Promise.all([payments, documents])
}

export type CrossedReminderAction =
  | {
      kind: 'open' | 'dismiss'
      body: Pick<CrossedReminderHint, 'amountCents' | 'remainderCents'>
    }
  | { kind: 'undo' | 'restore' }

/**
 * The user checked a sender's new bank account (#19): payments to it no
 * longer warn, and the GiroCode shows.
 */
export async function confirmSenderIban(
  client: QueryClient,
  senderId: number,
  iban: string,
) {
  await apiFetch(client, `/api/senders/${senderId}/ibans`, {
    method: 'POST',
    body: { iban },
  })
  refreshPayments(client)
}

export const paymentActions = {
  create: async (
    client: QueryClient,
    documentId: number,
    body: PaymentCreate,
  ) => {
    await apiFetch(client, `/api/documents/${documentId}/payment`, {
      method: 'POST',
      body,
    })
    client.removeQueries({ queryKey: paymentsKey, type: 'inactive' })
    refreshPayments(client)
  },
  update: async (client: QueryClient, id: number, body: PaymentUpdate) => {
    await apiFetch(client, `/api/payments/${id}`, { method: 'PUT', body })
    client.removeQueries({ queryKey: paymentsKey, type: 'inactive' })
    refreshPayments(client)
  },
  remove: async (
    client: QueryClient,
    id: number,
    stamp: PaymentRemove['stamp'],
  ) => {
    await apiFetch(client, `/api/payments/${id}`, {
      method: 'DELETE',
      body: { stamp },
    })
    client.removeQueries({ queryKey: paymentsKey, type: 'inactive' })
    refreshPayments(client, { removedPaymentId: id })
  },
  defer: async (client: QueryClient, body: PaymentDefer) => {
    try {
      const result = paymentDeferResponseSchema.parse(
        await apiFetch(client, '/api/payments/defer', {
          method: 'POST',
          body: paymentDeferSchema.parse(body),
        }),
      )
      refreshPayments(client)
      if (body.reason) void client.invalidateQueries({ queryKey: historyKey })
      return result
    } catch (error) {
      if (
        isGoneOrChanged(error) ||
        (error instanceof ApiError && error.status === 409)
      )
        void refreshPayments(client)
      throw error
    }
  },
  undefer: async (client: QueryClient, body: PaymentUndefer) => {
    const result = await apiFetch(client, '/api/payments/undefer', {
      method: 'POST',
      body,
    })
    refreshPayments(client)
    if (body.undo) void client.invalidateQueries({ queryKey: historyKey })
    return result
  },
  settle: async (client: QueryClient, settle: PaymentSettle) => {
    const result = parseResponse(
      paymentSettleResponseSchema,
      await apiFetch(client, '/api/payments/settle', {
        method: 'POST',
        body: settle,
      }),
    )
    refreshPayments(client)
    return result
  },
  /** Reopens only what is still settled as the user saw it (`settledAt`). */
  reopen: async (client: QueryClient, reopen: PaymentReopen) => {
    const result = parseResponse(
      paymentChangeResponseSchema,
      await apiFetch(client, '/api/payments/reopen', {
        method: 'POST',
        body: reopen,
      }),
    )
    refreshPayments(client)
    return result
  },
  /** Confirms the suggested remainder of a reminder after a payment (#35). */
  confirmRemainder: async (
    client: QueryClient,
    id: number,
    remainderCents: number,
    basisCents: number,
  ) => {
    await apiFetch(client, `/api/payments/${id}/remainder`, {
      method: 'POST',
      body: { remainderCents, basisCents },
    })
    refreshPayments(client)
  },
  /** Withdraws the confirmation: the full amount of the reminder counts again. */
  withdrawRemainder: async (client: QueryClient, id: number, stamp: string) => {
    await apiFetch(client, `/api/payments/${id}/remainder`, {
      method: 'DELETE',
      body: { stamp },
    })
    refreshPayments(client)
  },
  changeCrossedReminder: async (
    client: QueryClient,
    reminderPaymentId: number,
    action: CrossedReminderAction,
  ) => {
    const { kind } = action
    const suffix = kind === 'dismiss' || kind === 'restore' ? '/dismiss' : ''
    await apiFetch(
      client,
      `/api/payments/${reminderPaymentId}/crossed${suffix}`,
      {
        method: kind === 'open' || kind === 'dismiss' ? 'POST' : 'DELETE',
        body: 'body' in action ? action.body : undefined,
      },
    )
    await refreshPayments(client)
  },
}

export function deferralHint(
  deferral: Pick<PaymentDeferral, 'state' | 'until' | 'newLetter'> | null,
  dueDate: string | null,
  appointment = false,
) {
  if (deferral?.state === 'neuer-brief' && deferral.newLetter)
    return i18n.t('payments:deferral.newLetter', {
      until: String(formatDate(deferral.until)),
      arrived: String(formatReceived(deferral.newLetter.arrivedAt)),
    })
  if (deferral?.state === 'frist')
    return i18n.t(
      dueDate
        ? appointment
          ? 'payments:deferral.appointmentOnDate'
          : 'payments:deferral.deadlineOnDate'
        : appointment
          ? 'payments:deferral.appointment'
          : 'payments:deferral.deadline',
      {
        until: String(formatDate(deferral.until)),
        date: dueDate ? formatDate(dueDate) : undefined,
      },
    )
  return null
}

export function daysLabel(days: number) {
  return i18n.t('payments:deferral.days', { count: days })
}

export function deferralReturnDate(
  deferral: Pick<PaymentDeferral, 'returnsOn' | 'until'>,
  days?: number,
  appointment = false,
) {
  const date = formatDate(deferral.returnsOn)
  if (deferral.returnsOn >= deferral.until) return date
  const chosen = formatDate(deferral.until)
  return i18n.t(
    days === undefined
      ? 'payments:deferral.returnDate'
      : appointment
        ? 'payments:deferral.returnBeforeAppointment'
        : 'payments:deferral.returnBeforeDeadline',
    {
      date: String(date),
      chosen: String(chosen),
      days: days === undefined ? undefined : daysLabel(days),
    },
  )
}

export async function openLegacyPayments(
  client: QueryClient,
  request: PaymentOpenLegacy,
) {
  const result = parseResponse(
    paymentChangeResponseSchema,
    await apiFetch(client, '/api/payments/open-legacy', {
      method: 'POST',
      body: paymentOpenLegacySchema.parse(request),
    }),
  )
  refreshPayments(client)
  return result
}

export function openedLegacyText(id: number, superseded: number[]) {
  return superseded.includes(id)
    ? i18n.t('payments:reopening.oldLetterReplaced')
    : i18n.t('payments:reopening.oldLetterOpened')
}

/** What happened after reopening, e.g. "2 Zahlungen sind wieder offen." */
export function reopenedText({
  ids,
  superseded,
}: {
  ids: number[]
  superseded: number[]
}) {
  const open = ids.length - superseded.length
  const parts: string[] = []
  if (open > 0)
    parts.push(
      ids.length === 1
        ? i18n.t('payments:reopening.singleOpened')
        : i18n.t('payments:reopening.opened', { count: open }),
    )
  if (superseded.length > 0)
    parts.push(
      i18n.t('payments:reopening.stayedClosed', { count: superseded.length }),
    )
  return parts.join(' ')
}

/** Status of a payment in words, as on the payment page. */
export const paymentStatusLabels: Record<PaymentStatus, string> = {
  get offen() {
    return i18n.t('payments:status.open')
  },
  get ersetzt() {
    return i18n.t('payments:status.replaced')
  },
  get altbestand() {
    return i18n.t('payments:status.oldLetters')
  },
  get bezahlt() {
    return i18n.t('payments:status.paid')
  },
  get nicht_zu_bezahlen() {
    return i18n.t('payments:status.notPayable')
  },
}

export function paymentStatusLabel(status: PaymentStatus): string {
  return paymentStatusLabels[status]
}

const currencyFormats = new Map<string, Intl.NumberFormat>()
const decimalFormats = new Map<string, Intl.NumberFormat>()

/** An amount in the current locale, with its currency. */
export function formatAmount(amountCents: number, currency: string) {
  const locale = formatLocale()
  const key = `${locale}:${currency}`
  try {
    let formatter = currencyFormats.get(key)
    if (!formatter) {
      formatter = new Intl.NumberFormat(locale, { style: 'currency', currency })
      currencyFormats.set(key, formatter)
    }
    return formatter.format(amountCents / 100)
  } catch {
    // An unknown currency code still shows its amount.
    let formatter = decimalFormats.get(locale)
    if (!formatter) {
      formatter = new Intl.NumberFormat(locale, {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      })
      decimalFormats.set(locale, formatter)
    }
    return `${formatter.format(amountCents / 100)} ${currency}`
  }
}

/** The amount as typed into a banking app: "1234,56", without currency. */
export function amountForCopy(amountCents: number) {
  const euros = Math.floor(amountCents / 100)
  return `${euros},${String(amountCents % 100).padStart(2, '0')}`
}

/** Sums per currency, e.g. "123,45 € + 42,00 CHF". */
export function formatTotals(totals: CurrencyTotal[]) {
  if (totals.length === 0) return formatAmount(0, 'EUR')
  return totals
    .map(({ amountCents, currency }) => formatAmount(amountCents, currency))
    .join(' + ')
}

export function sumByCurrency(
  items: { amountCents: number; currency: string }[],
): CurrencyTotal[] {
  const totals = new Map<string, number>()
  for (const { amountCents, currency } of items)
    totals.set(currency, (totals.get(currency) ?? 0) + amountCents)
  return [...totals]
    .map(([currency, amountCents]) => ({ currency, amountCents }))
    .sort(
      (first, second) =>
        Number(second.currency === 'EUR') - Number(first.currency === 'EUR') ||
        first.currency.localeCompare(second.currency),
    )
}

/** An IBAN in groups of four, as printed on letters. */
export function formatIban(iban: string) {
  return iban.replace(/(.{4})(?=.)/gu, '$1 ')
}

export function dunningLabel(level: number) {
  return level > 0 ? i18n.t('payments:settlement.reminder', { level }) : null
}

export const fieldLabels: Record<PaymentField, string> = {
  get amount() {
    return i18n.t('payments:fields.amount')
  },
  get principal_amount() {
    return i18n.t('payments:fields.principalAmount')
  },
  get currency() {
    return i18n.t('payments:fields.currency')
  },
  get recipient() {
    return i18n.t('payments:fields.recipient')
  },
  get iban() {
    return i18n.t('payments:fields.iban')
  },
  get reference() {
    return i18n.t('payments:fields.reference')
  },
  get due_date() {
    return i18n.t('payments:fields.dueDate')
  },
  get dunning_level() {
    return i18n.t('payments:fields.reminderLevel')
  },
}

/** "bezahlt am 20.10.2026", "vor PostFuchs bezahlt", "als nicht zu bezahlen markiert am …". */
export function settlementText(ref: {
  status: SettledPaymentRef['status'] | string
  paidAt: string | null
  settledAt: string | null
}) {
  if (ref.status === 'bezahlt')
    return ref.paidAt
      ? i18n.t('payments:settlement.paidOn', { date: formatDate(ref.paidAt) })
      : i18n.t('payments:settlement.markedPaid', {
          date: ref.settledAt
            ? String(formatReceived(ref.settledAt))
            : i18n.t('payments:settlement.missingDate'),
        })
  return i18n.t('payments:settlement.markedNotPayable', {
    date: ref.settledAt
      ? String(formatReceived(ref.settledAt))
      : i18n.t('payments:settlement.missingDate'),
  })
}

/**
 * Copies text to the clipboard. The Clipboard API only works on HTTPS or
 * localhost; PostFuchs runs on plain HTTP in the home network, so a hidden
 * text field and the older copy command step in there.
 */
export async function copyText(text: string) {
  if (window.isSecureContext && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text)
      return true
    } catch {
      // Fall through to the older way.
    }
  }
  const field = document.createElement('textarea')
  field.value = text
  field.setAttribute('readonly', '')
  field.style.position = 'fixed'
  field.style.opacity = '0'
  document.body.append(field)
  field.select()
  field.setSelectionRange(0, text.length)
  let copied: boolean
  try {
    copied = document.execCommand('copy')
  } catch {
    copied = false
  }
  field.remove()
  return copied
}

export function deletedLetterText(deletedAt: string | null, inTrash = false) {
  // In the trash the letter can still be restored; deleted for good it is gone.
  return deletedAt
    ? i18n.t(
        inTrash ? 'payments:letter.inBinSince' : 'payments:letter.deletedOn',
        { date: String(formatReceived(deletedAt)) },
      )
    : inTrash
      ? i18n.t('payments:letter.inBin')
      : i18n.t('payments:letter.deleted')
}

/** Sums of what counts as open: a confirmed remainder instead of the full amount. */
export function sumPayable(
  items: { payableCents: number; currency: string }[],
): CurrencyTotal[] {
  return sumByCurrency(
    items.map(({ payableCents, currency }) => ({
      amountCents: payableCents,
      currency,
    })),
  )
}

/**
 * The case's latest settled payment as hint "Wieder offen", unless the
 * hint about a reminder after a payment already names it (#35).
 */
export function reopenedHint(payment: {
  reopenedAfter: SettledPaymentRef | null
  paidInCase: PaidInCase | null
}) {
  const ref = payment.reopenedAfter
  if (!ref) return null
  return payment.paidInCase?.payments.some(
    ({ paymentId }) => paymentId === ref.paymentId,
  )
    ? null
    : ref
}

/** "100,00 € bezahlt am 10.10.2026", several joined by "und". */
export function paidInCaseText(paid: PaidInCase, currency: string) {
  return paid.payments
    .map((payment) =>
      i18n.t('payments:settlement.amountWithStatus', {
        amount: formatAmount(payment.paidCents, currency),
        status: settlementText(payment),
      }),
    )
    .join(i18n.t('payments:settlement.listSeparator'))
}
