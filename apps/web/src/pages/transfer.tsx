import {
  transferIdParamsSchema,
  type PaymentListItem,
  type TransferAssign,
  type TransferDetail,
  type TransferPayment,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeftIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { Link, useNavigate, useParams } from 'react-router'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { useSaveNotice } from '@/components/save-notice'
import { SeenConflictNotice } from '@/components/seen-conflict-notice'
import { countLabel } from '@/components/settle-dialog'
import {
  TransferAmounts,
  TransferAssignmentConfirmation,
  TransferNote,
} from '@/components/transfer-details'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import { formatDate, formatReceived } from '@/lib/documents'
import {
  deletedLetterText,
  formatAmount,
  paymentActions,
  paymentListQuery,
  reopenedText,
  refreshPayments,
} from '@/lib/payments'
import { transferActions, transferQuery } from '@/lib/transfers'
import { sendWhenOnline } from '@/lib/offline-write'

export function TransferPage() {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const params = useParams()
  const id = transferIdParamsSchema.safeParse({ id: params.id }).data?.id
  const transfer = useQuery({
    ...transferQuery(client, id ?? 0),
    enabled: id !== undefined,
  })

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-4 px-4 py-5 wrap-anywhere">
      <Button variant="link" className="justify-self-start px-0" asChild>
        <Link
          to={
            transfer.data ? `/absender/${transfer.data.sender.id}` : '/absender'
          }
        >
          <ArrowLeftIcon aria-hidden="true" />
          {transfer.data
            ? t('transferPage.backToSender')
            : t('transferPage.backToSenders')}
        </Link>
      </Button>
      {id === undefined || transfer.isError ? (
        <FormError
          message={
            id === undefined
              ? t('transferPage.notFound')
              : errorMessage(transfer.error)
          }
        />
      ) : transfer.data ? (
        <TransferView
          key={transfer.data.id}
          transfer={transfer.data}
          checking={transfer.isFetching}
        />
      ) : (
        <p role="status">{t('transferPage.loading')}</p>
      )}
    </main>
  )
}

function TransferView({
  transfer,
  checking,
}: {
  transfer: TransferDetail
  checking: boolean
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const navigate = useNavigate()
  const [confirmIds, setConfirmIds] = useState<number[] | null>(null)
  const [assigning, setAssigning] = useState(false)
  const { notify } = useSaveNotice()
  // What did not happen stays on the page; only plain successes fade.
  const [kept, setKept] = useState('')
  const changing = useRef(false)
  const [conflict, setConflict] = useState<ApiError | null>(null)
  const reopen = useMutation({
    networkMode: 'always',
    mutationFn: (payment: TransferPayment) =>
      sendWhenOnline(() =>
        paymentActions.reopen(client, {
          ids: [payment.paymentId],
          settledAt: payment.settledAt,
        }),
      ),

    onSuccess: (result) => {
      if (result.superseded.length > 0) {
        setKept(reopenedText(result))
        return
      }
      setKept('')
      notify('ok', reopenedText(result))
    },
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const assign = useMutation({
    networkMode: 'always',
    mutationFn: (payment: TransferAssign) =>
      sendWhenOnline(() =>
        transferActions.assign(client, transfer.id, payment),
      ),

    onSuccess: () => {
      setAssigning(false)
      notify('ok', t('transferPage.assignedNotice'))
    },
    onError: (error) => {
      if (!isGoneOrChanged(error)) {
        notify('error', errorMessage(error))
        return
      }
      // The action already reloads payments and transfers.
      setAssigning(false)
      setConflict(error)
    },
    onSettled: releaseChange,
  })
  const undo = useMutation({
    networkMode: 'always',
    mutationFn: (ids: number[]) =>
      sendWhenOnline(() => transferActions.undo(client, transfer.id, ids)),
    onSettled: releaseChange,
    onError: (error) => {
      if (!isGoneOrChanged(error)) return
      setConfirmIds(null)
      setConflict(error)
      void refreshPayments(client)
    },
    onSuccess: (result) => {
      const transferNotice = [
        t('transferPage.removedNotice'),
        reopenedText(result),
      ]
        .filter(Boolean)
        .join(' ')
      void navigate(`/absender/${transfer.sender.id}`, {
        replace: true,
        state: { transferNotice },
      })
    },
  })
  const busy =
    checking || reopen.isPending || assign.isPending || undo.isPending

  function releaseChange() {
    changing.current = false
  }

  function startChange(mutate: () => void) {
    if (changing.current || busy) return
    changing.current = true
    setKept('')
    mutate()
  }

  return (
    <>
      <Card className="min-w-0">
        <CardHeader>
          <h1 className="text-2xl font-bold">
            <Trans
              t={t}
              i18nKey="transferPage.heading"
              components={{
                senderLink: (
                  <Link
                    className="underline"
                    to={`/absender/${transfer.sender.id}`}
                  >
                    {transfer.sender.name}
                  </Link>
                ),
              }}
            />
          </h1>
        </CardHeader>
        <CardContent className="grid gap-2">
          <p className="text-sm">
            {transfer.paidAt
              ? t('settlement.paidOn', { date: formatDate(transfer.paidAt) })
              : t('transferPage.unknownDate')}
          </p>
          <TransferAmounts {...transfer} />
          <TransferNote note={transfer.note} />
          <p className="text-sm text-muted-foreground">
            {transfer.createdBy
              ? t('transferPage.recordedBy', {
                  name: transfer.createdBy,
                  date: formatReceived(transfer.createdAt),
                })
              : t('transferPage.recordedOn', {
                  date: formatReceived(transfer.createdAt),
                })}
          </p>
        </CardContent>
      </Card>
      <div className="grid min-w-0 items-start gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
        <Card
          aria-label={t('transferPage.assignedPayments')}
          className="min-w-0"
        >
          <CardHeader>
            <CardTitle>{t('transferPage.assignedPayments')}</CardTitle>
          </CardHeader>
          <CardContent className="grid gap-3">
            {transfer.payments.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                {t('transferPage.noAssignedPayments')}
              </p>
            ) : (
              <ul className="grid min-w-0 gap-2">
                {transfer.payments.map((payment) => (
                  <li
                    key={payment.paymentId}
                    className="flex min-w-0 flex-wrap items-start justify-between gap-2 rounded-md border border-frame p-3 text-sm"
                  >
                    <div className="grid min-w-0 gap-1">
                      <p className="font-semibold">
                        {payment.occasion ?? t('transferPage.payment')}
                      </p>
                      <p>{formatAmount(payment.paidCents, payment.currency)}</p>
                      {payment.letterDate && (
                        <p>
                          {t('transferPage.letterDate', {
                            date: formatDate(payment.letterDate),
                          })}
                        </p>
                      )}
                      {payment.invoiceNumber && (
                        <p>
                          {t('transferPage.invoiceNumber', {
                            number: payment.invoiceNumber,
                          })}
                        </p>
                      )}
                      <p className="flex flex-wrap gap-x-3 gap-y-1">
                        <Link
                          to={`/zu-erledigen/${payment.paymentId}`}
                          className="underline"
                        >
                          {t('transferPage.payment')}
                        </Link>
                        {payment.documentId === null ? (
                          <span>
                            {payment.letterInTrash
                              ? t('letter.inBin')
                              : deletedLetterText(payment.letterDeletedAt)}
                          </span>
                        ) : (
                          <Link
                            to={`/ablage/${payment.documentId}`}
                            className="underline"
                          >
                            {t('transferPage.letter')}
                          </Link>
                        )}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={busy || payment.documentId === null}
                      busy={
                        reopen.isPending &&
                        reopen.variables.paymentId === payment.paymentId
                      }
                      busyLabel={t('transferPage.removingPayment')}
                      onClick={() => startChange(() => reopen.mutate(payment))}
                    >
                      {t('transferPage.removePayment')}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {kept && (
              <p role="status" className="text-sm text-emerald-800">
                {kept}
              </p>
            )}
          </CardContent>
        </Card>
        <div className="grid min-w-0 gap-4">
          <Card aria-label={t('transferPage.assign')} className="min-w-0">
            <CardHeader>
              <CardTitle>{t('transferPage.assign')}</CardTitle>
            </CardHeader>
            <CardContent className="grid gap-2">
              {assigning ? (
                <TransferAssignment
                  transfer={transfer}
                  busy={busy}
                  assigning={assign.isPending}
                  onAssign={(payment) =>
                    startChange(() => assign.mutate(payment))
                  }
                  onClose={() => {
                    if (!changing.current) setAssigning(false)
                  }}
                />
              ) : (
                <Button
                  variant="outline"
                  className="justify-self-start"
                  disabled={busy}
                  onClick={() => {
                    if (!changing.current) setAssigning(true)
                  }}
                >
                  {t('transferPage.assignPayment')}
                </Button>
              )}
            </CardContent>
          </Card>
          <Card aria-label={t('transferPage.manage')} className="min-w-0">
            <CardHeader>
              <CardTitle>{t('transferPage.manage')}</CardTitle>
            </CardHeader>
            <CardContent className="grid">
              <Button
                variant="outline"
                className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal"
                disabled={busy}
                onClick={() => {
                  undo.reset()
                  setConflict(null)
                  setConfirmIds(
                    transfer.payments.map(({ paymentId }) => paymentId),
                  )
                }}
              >
                {t('transferPage.undoWholeTransfer')}
              </Button>
            </CardContent>
          </Card>
        </div>
      </div>
      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      <Dialog
        open={confirmIds !== null}
        onOpenChange={(open) => {
          if (!open && !changing.current && !undo.isPending) setConfirmIds(null)
        }}
      >
        <DialogContent closeDisabled={undo.isPending}>
          <DialogTitle>{t('transferPage.undoTitle')}</DialogTitle>
          <DialogDescription>
            {confirmIds?.length
              ? t('transferPage.undoWithPayments', {
                  count: confirmIds.length,
                  payments: countLabel(confirmIds.length),
                })
              : t('transferPage.undoWithoutPayments')}
          </DialogDescription>
          <DialogHelp topic="transferUndo" />
          <FormError message={undo.isError ? errorMessage(undo.error) : null} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={undo.isPending}
              onClick={() => {
                if (!changing.current) setConfirmIds(null)
              }}
            >
              {t('transferDetails.cancel')}
            </Button>
            <Button
              variant="destructive"
              // A refresh in the background holds the click back; say so.
              busy={undo.isPending || checking}
              busyLabel={
                undo.isPending
                  ? t('transferPage.undoing')
                  : t('transferPage.loading')
              }
              onClick={() =>
                confirmIds && startChange(() => undo.mutate(confirmIds))
              }
            >
              {t('transferPage.undo')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function TransferAssignment({
  transfer,
  busy,
  assigning,
  onAssign,
  onClose,
}: {
  transfer: TransferDetail
  busy: boolean
  assigning: boolean
  onAssign: (payment: TransferAssign) => void
  onClose: () => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const id = useId()
  const [selection, setSelection] = useState<{
    payment: PaymentListItem
    unassignedCents: number
  } | null>(null)
  const open = useQuery(
    paymentListQuery(client, `absender=${transfer.sender.id}`),
  )
  const pending = open.isPending
  const checking = open.isFetching
  const error = open.error
  // The account the covered payments name, if any (one transfer, one payee).
  const choices = [
    ...(open.data?.items ?? []),
    ...(open.data?.deferred ?? []),
  ].filter(
    (payment) =>
      payment.status === 'offen' &&
      // The letter's own sender is the payee, as the server demands.
      payment.letterSenderId === transfer.sender.id &&
      payment.currency === transfer.currency &&
      (transfer.claimOwnerId === null ||
        payment.claimOwnerId === transfer.claimOwnerId) &&
      (!payment.iban || !transfer.iban || payment.iban === transfer.iban),
  )
  const difference = selection
    ? selection.unassignedCents - selection.payment.payableCents
    : 0
  const selected = selection?.payment
  const options = !selected
    ? choices
    : choices.some(({ id }) => id === selected.id)
      ? choices.map((payment) =>
          payment.id === selected.id ? selected : payment,
        )
      : [...choices, selected]
  const disabled = busy || checking || pending || !!error

  function assignSelected() {
    if (selection)
      onAssign({
        paymentId: selection.payment.id,
        stamp: selection.payment.stamp,
        unassignedCents: selection.unassignedCents,
      })
  }

  return (
    <div className="grid min-w-0 gap-2">
      <Label htmlFor={id}>{t('transferPage.openPayment')}</Label>
      <NativeSelect
        id={id}
        value={selection?.payment.id ?? ''}
        disabled={busy || checking || !!error}
        onChange={(event) => {
          const payment = choices.find(
            ({ id }) => String(id) === event.target.value,
          )
          setSelection(
            payment
              ? { payment, unassignedCents: transfer.unassignedCents }
              : null,
          )
        }}
      >
        <option value="">{t('transferPage.choosePayment')}</option>
        {!pending &&
          !error &&
          options.map((payment) => (
            <option key={payment.id} value={payment.id}>
              {payment.occasion ?? payment.recipient} ·{' '}
              {formatAmount(payment.payableCents, payment.currency)}
            </option>
          ))}
      </NativeSelect>
      {pending && (
        <p role="status" className="text-sm">
          {t('transferPage.loadingPayments')}
        </p>
      )}
      <FormError message={error ? errorMessage(error) : null} />
      {!pending && !error && options.length === 0 && (
        <p className="text-sm text-muted-foreground">
          {t('transferPage.noMatchingPayment')}
        </p>
      )}
      {difference !== 0 ? (
        <TransferAssignmentConfirmation
          difference={difference}
          currency={transfer.currency}
          disabled={disabled}
          assigning={assigning}
          onConfirm={assignSelected}
          onCancel={onClose}
        />
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            disabled={disabled || !selection}
            busy={assigning}
            busyLabel={t('transferDetails.assigning')}
            onClick={assignSelected}
          >
            {t('transferPage.assign')}
          </Button>
          <Button variant="outline" disabled={busy} onClick={onClose}>
            {t('transferDetails.cancel')}
          </Button>
        </div>
      )}
    </div>
  )
}
