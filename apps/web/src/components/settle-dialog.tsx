import {
  type PaymentListItem,
  type PaymentSettle,
  type PaymentSettleResponse,
  type SettledPaymentStatus,
} from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { TriangleAlertIcon } from 'lucide-react'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { today } from '@/lib/calendar'
import { sendWhenOnline } from '@/lib/offline-write'
import {
  AmountLanguageNotice,
  useAmountLanguageCheck,
} from '@/components/amount-language-check'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { TransferAmounts, TransferPart } from '@/components/transfer-details'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { DateField } from '@/components/moment-fields'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import {
  formatAmount,
  formatTotals,
  ibanWithoutSender,
  paymentActions,
  refreshPayments,
  settlementText,
  sumPayable,
} from '@/lib/payments'
import { onePayee, parseAmount, transferHintText } from '@/lib/transfers'

export type SettleRequest = {
  status: SettledPaymentStatus
  payments: PaymentListItem[]
}

export type SettledTransfer = {
  id: number
  amountCents: number
  currency: string
}

export function countLabel(count: number) {
  return i18n.t('payments:settleDialog.paymentCount', { count })
}

/**
 * Asks before settling: how many payments, which sum, and whether one of
 * them may already have been paid. Date and note apply to all of them.
 */
export function SettleDialog({
  request,
  onClose,
  onSettled,
  onConflict,
}: {
  request: SettleRequest | null
  onClose: () => void
  onConflict: (error: ApiError) => void
  onSettled: (
    result: PaymentSettleResponse,
    status: SettledPaymentStatus,
    transfer?: SettledTransfer,
  ) => void
}) {
  const submitting = useRef(false)
  const [saving, setSaving] = useState(false)

  function setSubmitting(value: boolean) {
    submitting.current = value
    setSaving(value)
  }

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => {
        if (!open && !submitting.current) onClose()
      }}
    >
      <DialogContent
        className="max-h-[90svh] overflow-y-auto"
        closeDisabled={saving}
      >
        {request && (
          <SettleForm
            setSubmitting={setSubmitting}
            request={request}
            onConflict={(error) => {
              onClose()
              onConflict(error)
            }}
            onDone={(result, transfer) => {
              onSettled(result, request.status, transfer)
              onClose()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function SettleForm({
  setSubmitting,
  request,
  onDone,
  onConflict,
}: {
  setSubmitting: (value: boolean) => void
  request: SettleRequest
  onConflict: (error: ApiError) => void
  onDone: (result: PaymentSettleResponse, transfer?: SettledTransfer) => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const submitting = useRef(false)
  const id = useId()
  const [paidAt, setPaidAt] = useState('')
  const [note, setNote] = useState('')
  const [amountText, setAmountText] = useState('')
  const amountCheck = useAmountLanguageCheck({ amount: amountText })
  const [includedIds, setIncludedIds] = useState<number[]>([])
  const paid = request.status === 'bezahlt'
  const canRecordTransfer = paid && onePayee(request.payments)
  const count = request.payments.length
  const currency = request.payments[0]?.currency ?? 'EUR'
  const amountCents = canRecordTransfer ? parseAmount(amountText) : null
  const invalidAmount =
    canRecordTransfer && amountText.trim() !== '' && amountCents === null
  const total = request.payments.reduce(
    (sum, payment) => sum + payment.payableCents,
    0,
  )
  const needsSelection = amountCents !== null && amountCents < total
  const included = needsSelection
    ? request.payments.filter(({ id: paymentId }) =>
        includedIds.includes(paymentId),
      )
    : request.payments
  const assignedCents = included.reduce(
    (sum, payment) => sum + payment.payableCents,
    0,
  )
  const settle = useMutation({
    networkMode: 'always',
    mutationFn: (body: PaymentSettle) =>
      sendWhenOnline(() => paymentActions.settle(client, body)),
    onSettled: () => {
      submitting.current = false
      setSubmitting(false)
    },
    onError: (error) => {
      if (!isGoneOrChanged(error)) return
      onConflict(error)
      void refreshPayments(client)
    },
    onSuccess: (result, body) =>
      onDone(
        result,
        result.transferId !== undefined && body.transfer
          ? {
              id: result.transferId,
              amountCents: body.transfer.amountCents,
              currency,
            }
          : undefined,
      ),
  })
  const warnings = request.payments.flatMap((payment) =>
    [
      payment.reopenedAfter?.status === 'bezahlt'
        ? payment.reopenedAfter
        : null,
      // Includes earlier ones marked as nothing to pay (#75).
      ...payment.duplicates,
      ...payment.relatedPaid,
    ]
      .filter((ref) => ref !== null)
      .map((ref) => ({ payment, ref })),
  )

  const possibleTransfers = request.payments.flatMap((payment) =>
    payment.possibleTransfers.map((transfer) => ({ payment, transfer })),
  )
  const ibanWarnings = paid
    ? [
        ...new Set(
          request.payments.flatMap((payment) => {
            const recipient = payment.recipient
            if (ibanWithoutSender(payment))
              return [t('settleDialog.ibanWithoutSender', { recipient })]
            return payment.ibanWarning
              ? [t('settleDialog.newBankDetails', { recipient })]
              : []
          }),
        ),
      ]
    : []
  const submitDisabled =
    settle.isPending ||
    invalidAmount ||
    amountCheck.blocked ||
    included.length === 0

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (submitDisabled || submitting.current) return
    submitting.current = true
    setSubmitting(true)
    settle.mutate({
      ids: included.map(({ id: paymentId }) => paymentId),
      status: request.status,
      paidAt: paid && paidAt ? paidAt : null,
      note,
      // What the user sees here; the server refuses if it changed (#35).
      expected: included.map(({ id, stamp }) => ({ id, stamp })),
      ...(amountCents === null
        ? {}
        : {
            transfer: {
              amountCents,
              iban: included.find(({ iban }) => iban !== null)?.iban ?? null,
            },
          }),
    })
  }

  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      <DialogTitle>
        {paid
          ? t('settleDialog.markPaidTitle', { count })
          : t('settleDialog.notPayableTitle', { count })}
      </DialogTitle>
      <DialogDescription>
        <Trans
          t={t}
          i18nKey="settleDialog.summary"
          count={count}
          values={{ amount: formatTotals(sumPayable(request.payments)) }}
          components={{ strong: <strong className="text-foreground" /> }}
        />
      </DialogDescription>
      <DialogHelp topic="settle" />
      {(warnings.length > 0 || possibleTransfers.length > 0) && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>{t('settleDialog.possiblyPaid')}</AlertTitle>
          <AlertDescription>
            <ul className="grid gap-1">
              {warnings.map(({ payment, ref }) => (
                <li
                  key={`${payment.id}-${ref.paymentId}`}
                  className="wrap-anywhere"
                >
                  <Trans
                    t={t}
                    i18nKey="settleDialog.earlierPayment"
                    values={{
                      amount: formatAmount(ref.paidCents, ref.currency),
                      status: settlementText(ref),
                    }}
                    components={{
                      recipient: <>{payment.recipient}</>,
                      paymentLink: (
                        <Link
                          to={`/zu-erledigen/${ref.paymentId}`}
                          className="underline"
                        />
                      ),
                    }}
                  />
                  {ref.documentId !== null && (
                    <>
                      {' · '}
                      <Link
                        to={`/ablage/${ref.documentId}`}
                        className="underline"
                      >
                        {t('settleDialog.relatedLetter')}
                      </Link>
                    </>
                  )}
                  {ref.transfer && (
                    <>
                      {' '}
                      · <TransferPart transfer={ref.transfer} separateLink />
                    </>
                  )}
                </li>
              ))}
              {possibleTransfers.map(({ payment, transfer }) => (
                <li
                  key={`transfer-${payment.id}-${transfer.id}`}
                  className="wrap-anywhere"
                >
                  <Trans
                    t={t}
                    i18nKey="settleDialog.possibleTransfer"
                    values={{ hint: transferHintText(transfer) }}
                    components={{
                      recipient: <>{payment.recipient}</>,
                      transferLink: (
                        <Link
                          to={`/ueberweisungen/${transfer.id}`}
                          className="underline"
                        />
                      ),
                    }}
                  />
                </li>
              ))}
            </ul>
          </AlertDescription>
        </Alert>
      )}
      {ibanWarnings.map((warning) => (
        <p
          key={warning}
          className="text-sm font-medium wrap-anywhere text-red-800 dark:text-red-300"
        >
          {warning}
        </p>
      ))}
      <fieldset disabled={settle.isPending} className="grid min-w-0 gap-3">
        {canRecordTransfer && (
          <div className="grid min-w-0 gap-1.5">
            <Label htmlFor={`${id}-amount`}>
              {t('settleDialog.transferredAmount')}
            </Label>
            <Input
              id={`${id}-amount`}
              inputMode="decimal"
              aria-describedby={
                invalidAmount
                  ? `${id}-amount-help ${id}-amount-error`
                  : `${id}-amount-help`
              }
              aria-invalid={invalidAmount || undefined}
              value={amountText}
              onChange={(event) => {
                const value = event.target.value
                amountCheck.typed('amount', value)
                setAmountText(value)
                const amount = parseAmount(value)
                if (amount === null || amount >= total) setIncludedIds([])
              }}
            />
            <p
              id={`${id}-amount-help`}
              className="text-sm text-muted-foreground"
            >
              {t('settleDialog.transferredAmountHint')}
            </p>
            {invalidAmount && (
              <p
                id={`${id}-amount-error`}
                role="alert"
                className="text-sm text-destructive"
              >
                {t('settleDialog.invalidAmount')}
              </p>
            )}
            <AmountLanguageNotice
              stale={amountCheck.stale('amount')}
              onConfirm={() => amountCheck.confirm('amount')}
            />
          </div>
        )}
        {paid && count > 1 && !canRecordTransfer && (
          <p className="text-sm text-muted-foreground">
            {t('settleDialog.differentRecipients')}
          </p>
        )}
        {needsSelection && (
          <fieldset className="grid min-w-0 gap-2">
            <legend className="mb-2 text-sm font-medium">
              {t('settleDialog.selectPaid')}
            </legend>
            {request.payments.map((payment) => (
              <Label
                key={payment.id}
                className="min-w-0 items-start gap-2 leading-normal"
              >
                <input
                  type="checkbox"
                  className="mt-0.5 size-5 shrink-0 accent-primary"
                  checked={includedIds.includes(payment.id)}
                  onChange={(event) => {
                    const checked = event.target.checked
                    setIncludedIds((ids) =>
                      checked
                        ? [...ids, payment.id]
                        : ids.filter((id) => id !== payment.id),
                    )
                  }}
                />
                <span className="min-w-0 wrap-anywhere">
                  {payment.recipient}
                  {payment.occasion && ` · ${payment.occasion}`}
                  {' · '}
                  {formatAmount(payment.payableCents, payment.currency)}
                </span>
              </Label>
            ))}
            <p className="text-sm text-muted-foreground">
              {t('settleDialog.unselectedStayOpen')}
            </p>
          </fieldset>
        )}
        {amountCents !== null && (
          <div className="grid gap-1">
            <TransferAmounts
              amountCents={amountCents}
              assignedCents={assignedCents}
              currency={currency}
              live
            />
            {amountCents !== assignedCents && (
              <p className="text-sm text-muted-foreground">
                {t('settleDialog.differenceHint')}
              </p>
            )}
          </div>
        )}
        {paid && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-date`}>{t('settleDialog.paidOn')}</Label>
            <DateField
              id={`${id}-date`}
              max={today()}
              maxMessage={t('settleDialog.futureDate')}
              value={paidAt}
              onChange={setPaidAt}
            />
            <p className="text-sm text-muted-foreground">
              {t('settleDialog.unknownPaidDate')}
            </p>
          </div>
        )}
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-note`}>{t('settleDialog.note')}</Label>
          <Textarea
            id={`${id}-note`}
            value={note}
            maxLength={500}
            placeholder={
              paid
                ? t('settleDialog.paidNoteExample')
                : t('settleDialog.notPayableNoteExample')
            }
            onChange={(event) => setNote(event.target.value)}
          />
        </div>
      </fieldset>
      <FormError message={settle.isError ? errorMessage(settle.error) : null} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="submit"
          disabled={submitDisabled}
          busy={settle.isPending}
          busyLabel={t('settleDialog.marking')}
          className="h-auto min-h-9 max-w-full whitespace-normal"
        >
          {paid
            ? t('settleDialog.markPaid', { count: included.length })
            : t('settleDialog.markNotPayable')}
        </Button>
      </div>
    </form>
  )
}
