import {
  maxTransferCents,
  transferCreateResponseSchema,
  transferDetailSchema,
  transferUndoResponseSchema,
  type PaymentListItem,
  type TransferAssign,
  type TransferCreate,
  type TransferRef,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { readAmount } from '@/lib/amount-input'
import { apiFetch, isGoneOrChanged, parseResponse } from '@/lib/api'
import { formatDate } from '@/lib/documents'
import { formatAmount, refreshPayments, transfersKey } from '@/lib/payments'

/** Cents of a transfer amount as typed in the display language, or null. */
export function parseAmount(text: string): number | null {
  const cents = readAmount(text)
  return typeof cents === 'number' && cents > 0 && cents <= maxTransferCents
    ? cents
    : null
}

/**
 * Whether these payments can be one transfer: the same sender of the letters
 * themselves (never one taken from a case), the same owner of the claim (a
 * collector's creditor, #19), the same currency and at most one bank
 * account. The server checks the same (onePayee in queries.ts).
 */
export function onePayee(
  payments: readonly Pick<
    PaymentListItem,
    'letterSenderId' | 'claimOwnerId' | 'currency' | 'iban'
  >[],
) {
  const [first] = payments
  return (
    first?.letterSenderId != null &&
    payments.every(
      (payment) =>
        payment.letterSenderId === first.letterSenderId &&
        payment.claimOwnerId === first.claimOwnerId &&
        payment.currency === first.currency,
    ) &&
    new Set(payments.flatMap(({ iban }) => (iban ? [iban] : []))).size <= 1
  )
}

export function transferQuery(client: QueryClient, id: number) {
  return queryOptions({
    queryKey: [...transfersKey, 'detail', id],
    queryFn: async ({ signal }) =>
      parseResponse(
        transferDetailSchema,
        await apiFetch(client, `/api/transfers/${id}`, { signal }),
      ),
  })
}

export const transferActions = {
  async create(client: QueryClient, body: TransferCreate) {
    const result = parseResponse(
      transferCreateResponseSchema,
      await apiFetch(client, '/api/transfers', { method: 'POST', body }),
    )
    refreshPayments(client)
    return result
  },
  async undo(client: QueryClient, id: number, paymentIds: number[]) {
    const { superseded } = parseResponse(
      transferUndoResponseSchema,
      await apiFetch(client, `/api/transfers/${id}/undo`, {
        method: 'POST',
        body: { paymentIds },
      }),
    )
    // Mark the removed detail stale without fetching it while it is still on screen.
    void client.invalidateQueries({
      queryKey: transferQuery(client, id).queryKey,
      refetchType: 'none',
    })
    refreshPayments(client, { removedTransferId: id })
    return { ids: paymentIds, superseded }
  },
  async assign(client: QueryClient, id: number, body: TransferAssign) {
    try {
      await apiFetch(client, `/api/transfers/${id}/payments`, {
        method: 'POST',
        body,
      })
    } catch (error) {
      if (isGoneOrChanged(error)) void refreshPayments(client)
      throw error
    }
    refreshPayments(client)
  },
}

export function unassignedText(cents: number, currency: string) {
  if (cents === 0) return i18n.t('payments:transfer.fullyAssigned')
  const amount = formatAmount(Math.abs(cents), currency)
  return cents > 0
    ? i18n.t('payments:transfer.unassigned', { amount })
    : i18n.t('payments:transfer.overassigned', { amount })
}

export function transferHintText(transfer: TransferRef) {
  const { paidAt, amountCents, currency, unassignedCents } = transfer
  const date = paidAt ? formatDate(paidAt) : undefined
  const difference =
    unassignedCents > 0
      ? i18n.t('payments:transfer.unassignedPart', {
          amount: formatAmount(unassignedCents, currency),
        })
      : unassignedText(unassignedCents, currency)
  return i18n.t(
    paidAt ? 'payments:transfer.datedHint' : 'payments:transfer.undatedHint',
    { date, amount: formatAmount(amountCents, currency), difference },
  )
}

export function invoiceCount(count: number) {
  return i18n.t('payments:transfer.invoiceCount', { count })
}
