import {
  giroCodePayload,
  singleLine,
  settledPaymentStatusSchema,
  type DocumentDetail,
  type PaymentDeferResponse,
  type PaymentDetail,
  type PaymentField,
  type PaymentUndefer,
  type SettledPaymentRef,
  type TransferAssign,
} from '@postfuchs/shared'
import {
  onlineManager,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  ArrowLeftIcon,
  CopyIcon,
  InfoIcon,
  TriangleAlertIcon,
} from 'lucide-react'
import { useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import {
  Link,
  useLocation,
  useNavigate,
  useParams,
  useSearchParams,
} from 'react-router'
import { HistoryPanel } from '@/components/history-panel'
import { FormError } from '@/components/auth-form'
import {
  CaseAssignDialog,
  type CaseAssignTarget,
} from '@/components/case-assign-dialog'
import { CrossedReminderNotice } from '@/components/crossed-reminder-notice'
import { DeferDialog, type DeferRequest } from '@/components/defer-dialog'
import { useSaveNotice } from '@/components/save-notice'
import { SeenConflictNotice } from '@/components/seen-conflict-notice'
import { DeferralNotice } from '@/components/deferral-notice'
import { GiroCode } from '@/components/girocode'
import { LetterDate } from '@/components/letter-date'
import { DocumentPreview } from '@/components/document-preview'
import { PaymentDialogContent } from '@/components/payment-dialog'
import { PaymentForm } from '@/components/payment-form'
import { SettleDialog, type SettleRequest } from '@/components/settle-dialog'
import {
  TransferAssignmentConfirmation,
  TransferNote,
  TransferPart,
} from '@/components/transfer-details'
import { Badge } from '@/components/ui/badge'
import { LetterStateBadge } from '@/components/ui/letter-state-badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import {
  documentQuery,
  documentTypeLabel,
  formatDate,
  formatReceived,
} from '@/lib/documents'
import {
  amountForCopy,
  confirmSenderIban,
  copyText,
  deferralHint,
  deferralReturnDate,
  deferChoicesQuery,
  dunningLabel,
  deletedLetterText,
  fieldLabels,
  formatAmount,
  formatIban,
  ibanWithoutSender,
  openedLegacyText,
  openLegacyPayments,
  paidInCaseText,
  paymentActions,
  reopenedHint,
  refreshPayments,
  paymentQuery,
  paymentStatusLabel,
  reopenedText,
  settlementText,
} from '@/lib/payments'
import { paymentBackLink } from '@/lib/return-path'
import {
  invoiceCount,
  transferActions,
  transferHintText,
  unassignedText,
} from '@/lib/transfers'
import { cn } from '@/lib/utils'
import { sendWhenOnline } from '@/lib/offline-write'
import { useWideScreen } from '@/lib/use-wide-screen'

export function PaymentPage() {
  const { id: rawId } = useParams()
  return <PaymentPageContent key={rawId} id={Number(rawId)} />
}

function PaymentPageContent({ id }: { id: number }) {
  const { t } = useTranslation(['payments', 'common'])
  const client = useQueryClient()
  const valid = Number.isSafeInteger(id) && id > 0
  const payment = useQuery({ ...paymentQuery(client, id), enabled: valid })
  const [conflict, setConflict] = useState<ApiError | null>(null)
  const online = useSyncExternalStore(onlineManager.subscribe, () =>
    onlineManager.isOnline(),
  )
  // Opened from a letter or the filing list: back there (#86).
  const back = paymentBackLink(useLocation().state)

  return (
    <main className="mx-auto grid w-full max-w-page min-w-0 gap-4 px-4 py-5">
      <Button
        variant="link"
        size="sm"
        className="justify-self-start px-0"
        asChild
      >
        {back ? (
          <Link to={back.to} state={back.state}>
            <ArrowLeftIcon aria-hidden="true" />
            {back.label}
          </Link>
        ) : (
          <Link to="/zu-erledigen">
            <ArrowLeftIcon aria-hidden="true" />
            {t('common:app.backToToDo')}
          </Link>
        )}
      </Button>
      <SeenConflictNotice
        error={conflict}
        onDismiss={() => setConflict(null)}
      />
      {!valid || payment.isError ? (
        <FormError
          message={
            !valid
              ? t('paymentPage.notFound')
              : conflict
                ? null
                : errorMessage(payment.error)
          }
        />
      ) : payment.data ? (
        <PaymentView
          payment={payment.data}
          setConflict={setConflict}
          // A cached answer may predate a withdrawn confirmation (#19).
          checking={
            !online ||
            payment.fetchStatus !== 'idle' ||
            !payment.isFetchedAfterMount
          }
        />
      ) : (
        <p role="status">{t('paymentPage.loading')}</p>
      )}
    </main>
  )
}

function PaymentView({
  payment,
  checking,
  setConflict,
}: {
  payment: PaymentDetail
  checking: boolean
  setConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const wide = useWideScreen()
  const letter = useQuery({
    ...documentQuery(client, payment.documentId ?? 0),
    enabled: payment.documentId !== null,
  })
  const [request, setRequest] = useState<SettleRequest | null>(null)
  const [deferRequest, setDeferRequest] = useState<DeferRequest | null>(null)
  const [lastDeferral, setLastDeferral] = useState<{
    body: PaymentUndefer
    until: string
  } | null>(null)
  const { notify } = useSaveNotice()
  // What did not happen stays on the page; only plain successes fade.
  const [kept, setKept] = useState('')
  const changing = useRef(false)
  const deferral =
    payment.status === 'offen' && payment.deferral?.state === 'zurueckgestellt'
      ? payment.deferral
      : null
  const choices = useQuery({
    ...deferChoicesQuery(client),
    enabled: deferral !== null && deferral.returnsOn < deferral.until,
  })
  const undefer = useMutation({
    networkMode: 'always',
    mutationFn: (body: PaymentUndefer) =>
      sendWhenOnline(() => paymentActions.undefer(client, body)),

    onSuccess: (_result, { undo }) => {
      setLastDeferral(null)
      // Undoing a change may bring back an earlier deferral.
      notify(
        'ok',
        undo
          ? t('paymentPage.deferralUndone')
          : t('paymentPage.backInListNotice'),
      )
    },
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const reopen = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() =>
        paymentActions.reopen(client, {
          ids: [payment.id],
          settledAt: payment.settledAt,
        }),
      ),

    onSuccess: (result) =>
      report(reopenedText(result), result.superseded.length > 0),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const openLegacy = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() => openLegacyPayments(client, { ids: [payment.id] })),

    onSuccess: (result) =>
      report(
        openedLegacyText(payment.id, result.superseded),
        result.superseded.includes(payment.id),
      ),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const amount = formatAmount(payment.payableCents, payment.currency)

  function releaseChange() {
    changing.current = false
  }

  function report(text: string, partial: boolean) {
    if (partial) {
      setKept(text)
      return
    }
    setKept('')
    notify('ok', text)
  }

  function startChange(mutate: () => void) {
    if (
      changing.current ||
      undefer.isPending ||
      reopen.isPending ||
      openLegacy.isPending
    )
      return
    changing.current = true
    setKept('')
    mutate()
  }

  function onDeferred(
    { ids, deferredAt }: PaymentDeferResponse,
    until: string,
  ) {
    setKept('')
    setLastDeferral({ body: { ids, deferredAt, undo: true }, until })
  }

  return (
    <>
      <h1 className="text-2xl font-bold break-words">
        {t('paymentPage.heading', { recipient: payment.recipient, amount })}
      </h1>
      <div className="grid min-w-0 gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <section
          aria-label={t('paymentPage.paymentInfo')}
          className="grid min-w-0 content-start gap-4"
        >
          <StatusLine payment={payment} />
          {(payment.crossedOpened || payment.crossedHint) && (
            <PaymentCard title={t('paymentPage.notices')}>
              {payment.crossedOpened ? (
                <CrossedReminderNotice
                  openedPaymentId={payment.id}
                  onConflict={setConflict}
                  onError={(message) => notify('error', message)}
                />
              ) : (
                payment.crossedHint && (
                  <CrossedReminderNotice
                    key={payment.crossedHint.reminderPaymentId}
                    hint={payment.crossedHint}
                    onConflict={setConflict}
                    onError={(message) => notify('error', message)}
                  />
                )
              )}
            </PaymentCard>
          )}
          {payment.documentId !== null && (
            <PaymentCard title={t('paymentPage.editPayment')}>
              <PaymentEditing
                payment={payment}
                documentId={payment.documentId}
                onConflict={setConflict}
              />
            </PaymentCard>
          )}
          {payment.transfer && (
            <PaymentCard
              title={t('paymentPage.partOfTransfer')}
              className="text-sm"
            >
              <p>
                {t(
                  payment.transfer.paidAt
                    ? 'paymentPage.datedTransfer'
                    : 'paymentPage.undatedTransfer',
                  {
                    amount: formatAmount(
                      payment.transfer.amountCents,
                      payment.transfer.currency,
                    ),
                    date: formatDate(payment.transfer.paidAt),
                    invoices: invoiceCount(payment.transfer.paymentCount),
                    unassigned: unassignedText(
                      payment.transfer.unassignedCents,
                      payment.transfer.currency,
                    ),
                  },
                )}
              </p>
              <Link
                to={`/ueberweisungen/${payment.transfer.id}`}
                className="justify-self-start underline"
              >
                {t('paymentPage.viewTransfer')}
              </Link>
            </PaymentCard>
          )}
          {deferral && (
            <PaymentCard title={t('paymentPage.deferred')}>
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span className="font-medium">
                  {t('paymentPage.deferredUntil', {
                    date: deferralReturnDate(
                      deferral,
                      choices.data?.daysBeforeDeadline,
                    ),
                  })}
                </span>
                {deferral.deadlineCleared && (
                  <Badge variant="secondary">
                    {t('paymentPage.deadlineCleared')}
                  </Badge>
                )}
                {deferral.deferredBy && (
                  <span className="wrap-anywhere">
                    {t('paymentPage.deferredBy', { name: deferral.deferredBy })}
                  </span>
                )}
                {payment.documentId !== null && (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={undefer.isPending}
                    busy={undefer.isPending && !undefer.variables.undo}
                    busyLabel={t('paymentPage.endingDeferral')}
                    onClick={() =>
                      startChange(() =>
                        undefer.mutate({
                          ids: [payment.id],
                          deferredAt: deferral.deferredAt,
                          undo: false,
                        }),
                      )
                    }
                  >
                    {t('paymentPage.endDeferral')}
                  </Button>
                )}
              </div>
            </PaymentCard>
          )}
          {deferralHint(payment.deferral, payment.dueDate) && (
            <PaymentCard title={t('paymentPage.backInList')}>
              <DeferralNotice
                deferral={payment.deferral}
                dueDate={payment.dueDate}
              />
            </PaymentCard>
          )}
          {/* An opened crossed reminder with a current remainder shows it
              above. Keep the payment notice for missing or stale confirmations. */}
          {(!payment.crossedOpened ||
            payment.remainder === null ||
            !payment.remainder.current) && (
            <PaidInCaseNotice payment={payment} onConflict={setConflict} />
          )}
          <IbanWarning
            // The question holds for exactly this sender and account.
            key={`${payment.ibanWarning?.senderId}:${payment.iban}`}
            payment={payment}
          />
          {payment.caseUncertain && (
            <PaymentCard title={t('paymentPage.uncertainCase')} tone="warning">
              <p>{t('paymentPage.uncertainCaseHint')}</p>
            </PaymentCard>
          )}
          {payment.sameFileOpen.length > 0 && (
            <PaymentCard title={t('paymentPage.sameFileNumber')} tone="warning">
              <p>
                <Trans
                  t={t}
                  i18nKey="paymentPage.sameFileHint"
                  components={{
                    payments: (
                      <>
                        {payment.sameFileOpen.map((other, index) => (
                          <span key={other.paymentId}>
                            {index > 0 && ', '}
                            <Link
                              to={`/zu-erledigen/${other.paymentId}`}
                              className="underline"
                            >
                              {t(
                                other.letterDate
                                  ? 'paymentPage.sameFileDatedLink'
                                  : 'paymentPage.sameFileLink',
                                {
                                  amount: formatAmount(
                                    other.amountCents,
                                    other.currency,
                                  ),
                                  date: formatDate(other.letterDate),
                                },
                              )}
                            </Link>
                          </span>
                        ))}
                      </>
                    ),
                  }}
                />
              </p>
            </PaymentCard>
          )}
          <Hints payment={payment} />
          {payment.status === 'offen' &&
            payment.possibleTransfers.length > 0 && (
              <PossibleTransfers
                payment={payment}
                checking={checking}
                onConflict={setConflict}
              />
            )}
          <Warnings payment={payment} />
          <PaymentDetails
            key={
              ibanWithoutSender(payment)
                ? `${payment.id}:${payment.stamp}`
                : undefined
            }
            payment={payment}
            checking={checking}
          />
          {/* Without its letter a payment stays as it is (#81). */}
          {payment.documentId !== null && (
            <PaymentCard title={t('paymentPage.settle')}>
              {payment.status === 'offen' ? (
                <div className="flex flex-wrap gap-2">
                  <Button
                    onClick={() =>
                      setRequest({ status: 'bezahlt', payments: [payment] })
                    }
                  >
                    {t('paymentPage.markPaid')}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() =>
                      setRequest({
                        status: 'nicht_zu_bezahlen',
                        payments: [payment],
                      })
                    }
                  >
                    {t('paymentPage.markNotPayable')}
                  </Button>
                  <Button
                    variant="outline"
                    disabled={undefer.isPending}
                    onClick={() => setDeferRequest({ payments: [payment] })}
                  >
                    {deferral
                      ? t('paymentPage.changeDeferral')
                      : t('paymentPage.defer')}
                  </Button>
                </div>
              ) : payment.status === 'ersetzt' ? (
                <p className="text-sm text-muted-foreground">
                  {t('paymentPage.replacedHint')}
                </p>
              ) : (
                <Button
                  variant="outline"
                  className="justify-self-start"
                  disabled={reopen.isPending || openLegacy.isPending}
                  busy={reopen.isPending || openLegacy.isPending}
                  busyLabel={t('paymentPage.opening')}
                  onClick={() =>
                    startChange(() => {
                      if (payment.status === 'altbestand') openLegacy.mutate()
                      else reopen.mutate()
                    })
                  }
                >
                  {payment.status === 'altbestand'
                    ? t('paymentPage.open')
                    : t('paymentPage.reopen')}
                </Button>
              )}
              {lastDeferral && payment.status === 'offen' && (
                <p
                  role="status"
                  className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-900"
                >
                  {t('paymentPage.deferredNotice', {
                    date: formatDate(lastDeferral.until),
                  })}
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={undefer.isPending}
                    busy={undefer.isPending && undefer.variables.undo}
                    busyLabel={t('transferPage.undoing')}
                    onClick={() =>
                      startChange(() => undefer.mutate(lastDeferral.body))
                    }
                  >
                    {t('transferPage.undo')}
                  </Button>
                </p>
              )}
              {kept && (
                <p role="status" className="text-sm text-emerald-800">
                  {kept}
                </p>
              )}
              {payment.transfer && (
                <p className="text-sm text-muted-foreground">
                  {t('paymentPage.reopenTransferHint')}
                </p>
              )}
            </PaymentCard>
          )}
          {(payment.documentId === null || letter.data) && (
            <PaymentCasePanel
              letter={payment.documentId === null ? undefined : letter.data}
              letterInTrash={payment.letterInTrash}
              description={`${payment.recipient} · ${amount}`}
            />
          )}
          <HistoryPanel
            scope={{ paymentId: payment.id }}
            description={t('paymentPage.historyScope')}
          />
          {letter.data?.case && (
            <PaymentCard title={t('paymentPage.lettersInCase')}>
              <ul className="grid gap-1.5 text-sm">
                {letter.data.case.documents.map((other) => (
                  <li key={other.id} className="min-w-0 break-words">
                    <Link
                      to={`/ablage/${other.id}`}
                      className="hover:underline"
                    >
                      {other.letterDate
                        ? formatDate(other.letterDate)
                        : formatReceived(other.receivedAt)}
                      {' – '}
                      {[
                        other.docType ? documentTypeLabel(other.docType) : null,
                        other.senderName,
                      ]
                        .filter(Boolean)
                        .join(', ') || t('paymentDialog.letter')}
                    </Link>
                    {other.id === payment.documentId && (
                      <span className="text-muted-foreground">
                        {' '}
                        {t('paymentPage.currentLetter')}
                      </span>
                    )}{' '}
                    <LetterStateBadge state={other.letterState} />
                  </li>
                ))}
              </ul>
            </PaymentCard>
          )}
        </section>
        {/* The letter next to the details, on phones below them. */}
        <section
          aria-label={t('paymentDialog.letter')}
          className="grid min-w-0 content-start gap-2"
        >
          {payment.documentId === null ? (
            <p className="text-sm text-muted-foreground">
              {deletedLetterText(
                payment.letterDeletedAt,
                payment.letterInTrash,
              )}
            </p>
          ) : (
            <>
              <h2 className="font-semibold">
                <Link
                  to={`/ablage/${payment.documentId}`}
                  className="hover:underline"
                >
                  {t('paymentPage.openLetter')}
                </Link>
              </h2>
              {letter.data ? (
                <DocumentPreview letter={letter.data} wide={wide} />
              ) : letter.isError ? (
                <FormError message={errorMessage(letter.error)} />
              ) : (
                <p role="status">{t('paymentDialog.letterLoading')}</p>
              )}
            </>
          )}
        </section>
      </div>
      <SettleDialog
        request={request}
        onClose={() => setRequest(null)}
        onConflict={setConflict}
        onSettled={(_result, status) => {
          setLastDeferral(null)
          setKept('')
          notify(
            'ok',
            status === 'bezahlt'
              ? t('paymentPage.markedPaid')
              : t('paymentPage.markedNotPayable'),
          )
        }}
      />
      <DeferDialog
        request={deferRequest}
        onClose={() => setDeferRequest(null)}
        onDeferred={onDeferred}
        onConflict={setConflict}
      />
    </>
  )
}

function PaymentCard({
  title,
  label = title,
  tone,
  className,
  children,
}: {
  title: string
  label?: string
  tone?: 'warning' | 'danger' | 'info'
  className?: string
  children: ReactNode
}) {
  const Icon = tone === 'danger' ? TriangleAlertIcon : InfoIcon
  return (
    <Card
      aria-label={label}
      className="min-w-0"
      role={tone ? 'alert' : undefined}
    >
      <CardHeader className={cn(tone === 'warning' && 'bg-amber-50')}>
        <CardTitle
          className={cn(
            'min-w-0 wrap-anywhere',
            tone && 'flex items-start gap-2',
            tone === 'danger' && 'text-destructive',
          )}
        >
          {tone && (
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
          )}
          {title}
        </CardTitle>
      </CardHeader>
      <CardContent
        className={cn(
          'grid min-w-0 gap-2 wrap-anywhere',
          tone && 'text-sm',
          className,
        )}
      >
        {children}
      </CardContent>
    </Card>
  )
}

function PaymentCasePanel({
  letter,
  letterInTrash,
  description,
}: {
  letter: DocumentDetail | undefined
  letterInTrash: boolean
  description: string
}) {
  const { t } = useTranslation('payments')
  const [target, setTarget] = useState<CaseAssignTarget | null>(null)
  const [notice, setNotice] = useState('')
  return (
    <PaymentCard title={t('paymentPage.case')}>
      {letter ? (
        <>
          {letter.case ? (
            <Link
              to={`/ablage?vorgang=${letter.case.id}`}
              className="font-medium break-words hover:underline"
            >
              {letter.case.title}
            </Link>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('paymentPage.unassignedCase')}
            </p>
          )}
          <Button
            variant="outline"
            className="justify-self-start"
            aria-haspopup="dialog"
            onClick={() =>
              setTarget({
                documentId: letter.id,
                description,
                currentCaseId: letter.case?.id ?? null,
                sender: letter.sender,
                allowRemove: false,
              })
            }
          >
            {letter.case
              ? t('paymentPage.changeCase')
              : t('paymentPage.assignCase')}
          </Button>
          <p role="status" className="text-sm text-emerald-800 empty:hidden">
            {notice}
          </p>
          <CaseAssignDialog
            target={target}
            onClose={() => setTarget(null)}
            onAssigned={setNotice}
          />
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          {letterInTrash
            ? t('paymentPage.caseLetterInBin')
            : t('paymentPage.caseLetterDeleted')}
        </p>
      )}
    </PaymentCard>
  )
}

function StatusLine({ payment }: { payment: PaymentDetail }) {
  const { t } = useTranslation('payments')
  const dunning = dunningLabel(payment.dunningLevel)
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-sm">
      <Badge variant={payment.status === 'bezahlt' ? 'success' : 'secondary'}>
        {paymentStatusLabel(payment.status)}
      </Badge>
      {payment.origin === 'user' && (
        <Badge variant="secondary">{t('paymentPage.createdByYou')}</Badge>
      )}
      {payment.overdue && (
        <Badge variant="destructive">{t('paymentPage.overdue')}</Badge>
      )}
      {dunning && <Badge variant="destructive">{dunning}</Badge>}
      {(payment.status === 'bezahlt' ||
        payment.status === 'nicht_zu_bezahlen') && (
        <span className="min-w-0 wrap-anywhere">
          {payment.settledBy
            ? t('paymentPage.settledBy', {
                settlement: settlementText(payment),
                name: payment.settledBy,
              })
            : settlementText(payment)}
          {payment.note &&
            t('paymentPage.settlementNote', { note: payment.note })}
        </span>
      )}
    </div>
  )
}

function PaymentEditing({
  payment,
  documentId,
  onConflict,
}: {
  payment: PaymentDetail
  documentId: number
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const navigate = useNavigate()
  const { state } = useLocation()
  const [search, setSearch] = useSearchParams()
  const [removing, setRemoving] = useState<string | null>(null)
  const locked =
    settledPaymentStatusSchema.safeParse(payment.status).success ||
    payment.transfer !== null
  const correct = search.get('korrigieren') === '1'
  const submitting = useRef(false)
  const remove = useMutation({
    networkMode: 'always',
    mutationFn: (stamp: string) =>
      sendWhenOnline(() => paymentActions.remove(client, payment.id, stamp)),
    onError: (error) => {
      if (!isGoneOrChanged(error)) return
      setRemoving(null)
      onConflict(error)
      void refreshPayments(client)
    },
    onSettled: () => {
      submitting.current = false
    },
    onSuccess: () => {
      const back = paymentBackLink(state)
      const to = `/ablage/${documentId}`
      void navigate(to, {
        replace: true,
        state: back?.to === to ? back.state : undefined,
      })
    },
  })

  function setCorrect(open: boolean) {
    const next = new URLSearchParams(search)
    if (open) next.set('korrigieren', '1')
    else next.delete('korrigieren')
    setSearch(next, { replace: true, state, preventScrollReset: true })
  }

  return (
    <div className="flex flex-wrap gap-2">
      <Dialog open={correct} onOpenChange={setCorrect}>
        <DialogTrigger asChild>
          <Button variant="outline">{t('paymentPage.correct')}</Button>
        </DialogTrigger>
        <PaymentDialogContent
          title={t('paymentPage.correctPayment')}
          documentId={documentId}
        >
          <PaymentForm
            payment={payment}
            locked={locked}
            onSaved={() => setCorrect(false)}
            onGone={(error) => {
              setCorrect(false)
              onConflict(error)
              void refreshPayments(client)
            }}
          />
        </PaymentDialogContent>
      </Dialog>
      {(!locked || removing !== null) && (
        <Dialog
          open={removing !== null}
          onOpenChange={(open) => {
            if (submitting.current || remove.isPending) return
            if (open) remove.reset()
            setRemoving(open ? payment.stamp : null)
          }}
        >
          <DialogTrigger asChild>
            <Button variant="outline">{t('paymentPage.remove')}</Button>
          </DialogTrigger>
          <DialogContent closeDisabled={remove.isPending}>
            <DialogTitle>{t('paymentPage.removePaymentTitle')}</DialogTitle>
            <DialogDescription>
              {t('paymentPage.removePaymentHint')}
            </DialogDescription>
            <FormError
              message={remove.isError ? errorMessage(remove.error) : null}
            />
            <div className="flex flex-wrap justify-end gap-2">
              <DialogClose asChild>
                <Button variant="outline" disabled={remove.isPending}>
                  {t('transferDetails.cancel')}
                </Button>
              </DialogClose>
              <Button
                variant="destructive"
                busy={remove.isPending}
                busyLabel={t('paymentPage.removing')}
                onClick={() => {
                  if (!removing || submitting.current || remove.isPending)
                    return
                  submitting.current = true
                  remove.mutate(removing)
                }}
              >
                {t('paymentPage.remove')}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      )}
    </div>
  )
}

/** Links to an earlier payment and its letter. */
export function RefLinks({ target }: { target: SettledPaymentRef }) {
  const { t } = useTranslation('payments')
  return (
    <>
      <Link to={`/zu-erledigen/${target.paymentId}`} className="underline">
        {t('paymentPage.earlierPayment')}
      </Link>
      {target.documentId !== null && (
        <>
          {' · '}
          <Link to={`/ablage/${target.documentId}`} className="underline">
            {t('settleDialog.relatedLetter')}
          </Link>
        </>
      )}
      {target.transfer && (
        <>
          {' '}
          · <TransferPart transfer={target.transfer} separateLink />
        </>
      )}
    </>
  )
}

function PossibleTransfers({
  payment,
  checking,
  onConflict,
}: {
  payment: PaymentDetail
  checking: boolean
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const submitting = useRef(false)
  const [confirmation, setConfirmation] = useState<{
    transferId: number
    body: TransferAssign
    difference: number
    currency: string
  } | null>(null)
  const assign = useMutation({
    networkMode: 'always',
    mutationFn: ({
      transferId,
      body,
    }: {
      transferId: number
      body: TransferAssign
    }) =>
      sendWhenOnline(() => transferActions.assign(client, transferId, body)),

    onSuccess: () => {
      setConfirmation(null)
      notify('ok', t('transferPage.assignedNotice'))
    },
    onError: (error) => {
      if (!isGoneOrChanged(error)) {
        notify('error', errorMessage(error))
        return
      }
      setConfirmation(null)
      onConflict(error)
    },
    onSettled: () => {
      submitting.current = false
    },
  })
  const busy = checking || assign.isPending

  function assignPayment(selection: NonNullable<typeof confirmation>) {
    if (submitting.current || busy) return
    submitting.current = true
    assign.mutate(selection)
  }

  return (
    <PaymentCard title={t('settleDialog.possiblyPaid')} tone="danger">
      <ul className="grid min-w-0 gap-3">
        {payment.possibleTransfers.map((transfer) => {
          const difference = transfer.unassignedCents - payment.payableCents
          return (
            <li key={transfer.id} className="grid min-w-0 gap-1">
              <p>{transferHintText(transfer)}</p>
              <TransferNote note={transfer.note} />
              <Link
                to={`/ueberweisungen/${transfer.id}`}
                className="justify-self-start underline"
              >
                {t('paymentPage.viewTransfer')}
              </Link>
              {confirmation?.transferId === transfer.id ? (
                <TransferAssignmentConfirmation
                  difference={confirmation.difference}
                  currency={confirmation.currency}
                  disabled={busy}
                  assigning={
                    assign.isPending &&
                    assign.variables.transferId === transfer.id
                  }
                  onConfirm={() => assignPayment(confirmation)}
                  onCancel={() => {
                    if (!submitting.current) setConfirmation(null)
                  }}
                />
              ) : (
                <Button
                  variant="outline"
                  className="h-auto min-h-9 max-w-full justify-self-start whitespace-normal"
                  disabled={busy}
                  busy={
                    assign.isPending &&
                    assign.variables.transferId === transfer.id
                  }
                  busyLabel={t('transferDetails.assigning')}
                  onClick={() => {
                    if (submitting.current || busy) return
                    const selection = {
                      transferId: transfer.id,
                      body: {
                        paymentId: payment.id,
                        stamp: payment.stamp,
                        unassignedCents: transfer.unassignedCents,
                      },
                      difference,
                      currency: transfer.currency,
                    }
                    if (difference === 0) {
                      setConfirmation(null)
                      assignPayment(selection)
                    } else {
                      setConfirmation(selection)
                    }
                  }}
                >
                  {t('paymentPage.assignToTransfer')}
                </Button>
              )}
            </li>
          )
        })}
      </ul>
    </PaymentCard>
  )
}

/** Earlier payments: the case was reopened, or this may be paid twice. */
function Hints({ payment }: { payment: PaymentDetail }) {
  const { t } = useTranslation('payments')
  // Paid payments of the case are named by PaidInCaseNotice.
  const reopenedAfter = reopenedHint(payment)
  if (
    !reopenedAfter &&
    payment.duplicates.length === 0 &&
    payment.relatedPaid.length === 0
  )
    return null
  return (
    <PaymentCard
      title={
        reopenedAfter
          ? t('paymentPage.openAgain')
          : t('settleDialog.possiblyPaid')
      }
      tone="danger"
    >
      {reopenedAfter && (
        <p>
          <Trans
            t={t}
            i18nKey="paymentPage.reopenedAfter"
            values={{
              amount: formatAmount(
                reopenedAfter.paidCents,
                reopenedAfter.currency,
              ),
              settlement: settlementText(reopenedAfter),
            }}
            components={{ links: <RefLinks target={reopenedAfter} /> }}
          />
        </p>
      )}
      {payment.relatedPaid.length > 0 && (
        <div className="grid gap-1">
          <p>
            {t('paymentPage.relatedPaidHint', {
              count: payment.relatedPaid.length,
            })}
          </p>
          <ul className="grid gap-1">
            {payment.relatedPaid.map((related) => (
              <li key={related.paymentId}>
                <Trans
                  t={t}
                  i18nKey="paymentPage.relatedPayment"
                  values={{
                    amount: formatAmount(related.paidCents, related.currency),
                    settlement: settlementText(related),
                  }}
                  components={{ links: <RefLinks target={related} /> }}
                />
              </li>
            ))}
          </ul>
        </div>
      )}
      {payment.duplicates.map((duplicate) => (
        <p key={duplicate.paymentId}>
          <Trans
            t={t}
            i18nKey="paymentPage.duplicatePayment"
            values={{
              amount: formatAmount(duplicate.paidCents, duplicate.currency),
              settlement: settlementText(duplicate),
            }}
            components={{ links: <RefLinks target={duplicate} /> }}
          />
        </p>
      ))}
    </PaymentCard>
  )
}

/**
 * A known sender names a bank account PostFuchs does not trust for it (#19):
 * a typical sign of a forged invoice. The GiroCode stays hidden until the
 * user confirms the account; the confirmation holds for the sender.
 */
function IbanWarning({ payment }: { payment: PaymentDetail }) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const submitting = useRef(false)
  const [asking, setAsking] = useState(false)
  const warning = payment.ibanWarning
  const confirm = useMutation({
    networkMode: 'always',
    mutationFn: () =>
      sendWhenOnline(() =>
        confirmSenderIban(client, warning!.senderId, payment.iban!),
      ),

    onSuccess: () => notify('ok', t('paymentPage.bankDetailsConfirmed')),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: () => {
      submitting.current = false
    },
  })
  if (!warning || !payment.iban) return null
  const sender = payment.sender?.name ?? t('paymentPage.senderFallback')
  return (
    <PaymentCard
      tone="danger"
      label={t('paymentPage.newBankDetails')}
      title={
        warning.enteredByHand
          ? t('paymentPage.checkManualBankDetails')
          : t('paymentPage.checkNewBankDetails')
      }
    >
      {warning.enteredByHand && <p>{t('paymentPage.manualBankDetailsHint')}</p>}
      <p>
        {!warning.enteredByHand && (
          <>
            <Trans
              t={t}
              i18nKey="paymentPage.senderIban"
              components={{
                sender: <>{sender}</>,
                iban: (
                  <span className="font-mono">{formatIban(payment.iban)}</span>
                ),
              }}
            />{' '}
          </>
        )}
        {warning.trustedIbans.length === 0 ? (
          t('paymentPage.noConfirmedBankDetails')
        ) : (
          <Trans
            t={t}
            i18nKey="paymentPage.knownIbans"
            components={{
              accounts: (
                <>
                  {warning.trustedIbans.map((iban, index) => (
                    <span key={iban}>
                      {index > 0 && t('settlement.listSeparator')}
                      <span className="font-mono">{formatIban(iban)}</span>
                    </span>
                  ))}
                </>
              ),
            }}
          />
        )}
      </p>
      <p>{t('paymentPage.bankDetailsFraudHint')}</p>
      {asking ? (
        <div className="grid gap-2">
          <p className="font-medium">
            {t('paymentPage.confirmBankDetailsHint', { sender })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button
              variant="destructive"
              busy={confirm.isPending}
              busyLabel={t('paymentPage.confirming')}
              onClick={() => {
                if (submitting.current || confirm.isPending) return
                submitting.current = true
                confirm.mutate()
              }}
            >
              {t('paymentPage.bankDetailsChecked')}
            </Button>
            <Button
              variant="outline"
              disabled={confirm.isPending}
              onClick={() => {
                if (!submitting.current) setAsking(false)
              }}
            >
              {t('transferDetails.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          variant="outline"
          className="justify-self-start"
          onClick={() => setAsking(true)}
        >
          {t('paymentPage.confirmBankDetails')}
        </Button>
      )}
    </PaymentCard>
  )
}

function Warnings({ payment }: { payment: PaymentDetail }) {
  const { t } = useTranslation('payments')
  const uncertain = payment.uncertain.map((field) => fieldLabels[field])
  if (uncertain.length === 0 && !payment.invalidIban) return null
  return (
    <PaymentCard title={t('paymentPage.checkLetter')} tone="danger">
      {payment.invalidIban && (
        <p>{t('paymentPage.invalidIbanHint', { iban: payment.invalidIban })}</p>
      )}
      {uncertain.length > 0 && (
        <p>
          {t('paymentPage.uncertainFields', { fields: uncertain.join(', ') })}
        </p>
      )}
    </PaymentCard>
  )
}

function CopyButton({ label, text }: { label: string; text: string }) {
  const { t } = useTranslation('payments')
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <Button
      variant="outline"
      size="sm"
      aria-label={t('paymentPage.copyField', { label })}
      onClick={() =>
        void copyText(text).then((ok) => setState(ok ? 'copied' : 'failed'))
      }
    >
      <CopyIcon aria-hidden="true" />
      {state === 'copied'
        ? t('paymentPage.copied')
        : state === 'failed'
          ? t('paymentPage.copyFailed')
          : t('paymentPage.copy')}
    </Button>
  )
}

function Row({
  label,
  field,
  uncertain: marked,
  payment,
  copy,
  children,
}: {
  label: string
  field?: PaymentField
  /** Marks the row; by default, when the analysis is unsure about `field`. */
  uncertain?: boolean
  payment: PaymentDetail
  copy?: string
  children: ReactNode
}) {
  const { t } = useTranslation('payments')
  const uncertain =
    marked ?? (field !== undefined && payment.uncertain.includes(field))
  return (
    <div
      className={cn(
        'grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 py-2',
        uncertain && '-mx-2 rounded-md bg-amber-50 px-2',
      )}
    >
      <dt className="col-span-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
        {label}
        {payment.origin === 'ai' &&
          payment.userFields.some((confirmed) => confirmed === field) && (
            <Badge variant="secondary" className="px-2 py-0 text-xs">
              {t('paymentPage.confirmedByYou')}
            </Badge>
          )}
        {uncertain && (
          <Badge variant="destructive" className="px-2 py-0 text-xs">
            {t('paymentPage.uncertain')}
          </Badge>
        )}
      </dt>
      <dd className="min-w-0 font-medium break-words">{children}</dd>
      {copy !== undefined && <CopyButton label={label} text={copy} />}
    </div>
  )
}

/** The local check expires when this payment changes or the page closes. */
function PaymentDetails({
  payment,
  checking,
}: {
  payment: PaymentDetail
  checking: boolean
}) {
  const { t } = useTranslation('payments')
  const [checked, setChecked] = useState(false)
  const withoutSender = ibanWithoutSender(payment)
  const needsCheck = withoutSender && !checked
  const blocked = payment.ibanWarning !== null || needsCheck
  return (
    <>
      {needsCheck && payment.iban && (
        <PaymentCard tone="danger" title={t('paymentPage.ibanWithoutSender')}>
          <p>
            {t('paymentPage.noSenderHint', { iban: formatIban(payment.iban) })}
          </p>
          <p>{t('paymentPage.checkScope')}</p>
          <Button
            className="max-w-full justify-self-start whitespace-normal"
            disabled={checking}
            onClick={() => setChecked(true)}
          >
            {t('paymentPage.checkThisIban')}
          </Button>
        </PaymentCard>
      )}
      <Details payment={payment} checking={checking} blocked={blocked} />
      <GiroCodePanel payment={payment} checking={checking} blocked={blocked} />
    </>
  )
}

function Details({
  payment,
  checking,
  blocked,
}: {
  payment: PaymentDetail
  checking: boolean
  blocked: boolean
}) {
  const { t } = useTranslation('payments')
  return (
    <PaymentCard title={t('paymentPage.details')} className="py-2">
      <dl className="divide-y divide-frame">
        <Row
          label={t('fields.recipient')}
          field="recipient"
          payment={payment}
          copy={singleLine(payment.recipient)}
        >
          {payment.recipient}
        </Row>
        <Row
          label={t('fields.iban')}
          field="iban"
          payment={payment}
          // No copying past the warning about a new account (#19).
          copy={blocked || checking ? undefined : (payment.iban ?? undefined)}
        >
          {payment.iban ? (
            <span className="font-mono">
              {formatIban(payment.iban)}
              {blocked && (
                <Badge
                  variant="destructive"
                  className="ml-2 px-2 py-0 font-sans text-xs"
                >
                  {payment.ibanWarning
                    ? t('paymentPage.ibanUnconfirmed')
                    : t('paymentPage.ibanWithoutSender')}
                </Badge>
              )}
            </span>
          ) : (
            <span className="text-muted-foreground">
              {payment.invalidIban
                ? t('paymentPage.seeLetterForInvalidIban')
                : t('paymentPage.notRecognised')}
            </span>
          )}
        </Row>
        <Row
          label={t('fields.amount')}
          field="amount"
          payment={payment}
          copy={amountForCopy(payment.payableCents)}
        >
          {formatAmount(payment.payableCents, payment.currency)}
          {payment.payableCents !== payment.amountCents && (
            <span className="block text-sm font-normal text-muted-foreground">
              {t('paymentPage.remainderComparedWithLetter', {
                amount: formatAmount(payment.amountCents, payment.currency),
              })}
            </span>
          )}
          {!payment.userFields.includes('principal_amount') &&
            payment.principalCents !== null &&
            payment.principalCents !== payment.amountCents && (
              <span className="block text-sm font-normal text-muted-foreground">
                {t('paymentPage.principalPortion', {
                  amount: formatAmount(
                    payment.principalCents,
                    payment.currency,
                  ),
                })}
              </span>
            )}
        </Row>
        {payment.userFields.includes('currency') && (
          <Row label={t('fields.currency')} field="currency" payment={payment}>
            {payment.currency}
          </Row>
        )}
        {payment.userFields.includes('principal_amount') && (
          <Row
            label={t('fields.principalAmount')}
            field="principal_amount"
            payment={payment}
          >
            {payment.principalCents === null
              ? t('paymentPage.notEntered')
              : formatAmount(payment.principalCents, payment.currency)}
          </Row>
        )}
        <Row
          label={t('fields.reference')}
          field="reference"
          payment={payment}
          // One line, as banking apps expect it (like the GiroCode).
          copy={
            payment.referenceText === null
              ? undefined
              : singleLine(payment.referenceText)
          }
        >
          {payment.referenceText ?? (
            <span className="text-muted-foreground">
              {t('paymentPage.notRecognised')}
            </span>
          )}
        </Row>
        <Row label={t('fields.dueDate')} field="due_date" payment={payment}>
          {payment.dueDate ? (
            formatDate(payment.dueDate)
          ) : (
            <span className="text-muted-foreground">
              {t('paymentPage.notRecognised')}
            </span>
          )}
        </Row>
        <Row
          label={t('paymentPage.letterDate')}
          uncertain={payment.letterDateState === 'unsicher'}
          payment={payment}
        >
          {/* The row itself carries the "unsicher" mark. */}
          <LetterDate
            letterDate={payment.letterDate}
            state={payment.letterDateState}
            mark={false}
            receivedAt={payment.receivedAt}
          />
        </Row>
        {payment.occasion && (
          <Row label={t('paymentPage.occasion')} payment={payment}>
            <span className="font-normal">{payment.occasion}</span>
          </Row>
        )}
      </dl>
    </PaymentCard>
  )
}

const giroCodeProblems = {
  currency: 'paymentPage.giroCodeProblems.currency',
  iban: 'paymentPage.giroCodeProblems.iban',
  amount: 'paymentPage.giroCodeProblems.amount',
  recipient: 'paymentPage.giroCodeProblems.recipient',
  reference: 'paymentPage.giroCodeProblems.reference',
  length: 'paymentPage.giroCodeProblems.length',
} as const

/**
 * The GiroCode carries the stored values unchanged. When amount or IBAN were
 * read uncertainly, it shows only after the user compared them with the letter.
 */
function GiroCodePanel({
  payment,
  checking,
  blocked,
}: {
  payment: PaymentDetail
  checking: boolean
  blocked: boolean
}) {
  const { t } = useTranslation('payments')
  // A new analysis may change the QR content or which fields need checking.
  const [checkedKey, setCheckedKey] = useState<string | null>(null)
  if (payment.status !== 'offen') return null
  // A remainder counts only once the user confirmed it (#35).
  const result = giroCodePayload({
    ...payment,
    amountCents: payment.payableCents,
  })
  // A currency read uncertainly may have been turned into euro.
  const needsCheck = (
    [
      'amount',
      // A confirmed remainder rests on the principal (#35).
      ...(payment.payableCents !== payment.amountCents
        ? (['principal_amount'] as const)
        : []),
      'currency',
      'iban',
      'recipient',
      'reference',
    ] as const
  )
    // Without a sender the separate check already covers the IBAN.
    .filter(
      (field) =>
        payment.uncertain.includes(field) &&
        !(field === 'iban' && ibanWithoutSender(payment)),
    )
    .map((field) => fieldLabels[field])
  const checkKey = result.ok
    ? JSON.stringify([result.payload, needsCheck])
    : null
  return (
    <PaymentCard title={t('giroCode.title')}>
      {!result.ok ? (
        <p className="text-sm text-muted-foreground">
          {t(giroCodeProblems[result.reason])}
        </p>
      ) : checking ? (
        // Only a current answer says whether the account still needs a check.
        <p role="status" className="text-sm text-muted-foreground">
          {t('paymentPage.checkingDetails')}
        </p>
      ) : blocked ? (
        <p className="text-sm font-medium text-red-800">
          {payment.ibanWarning
            ? t('paymentPage.confirmBankDetailsFirst')
            : t('paymentPage.checkThisIbanFirst')}
        </p>
      ) : needsCheck.length > 0 && checkedKey !== checkKey ? (
        <>
          <p className="text-sm">
            {t('paymentPage.checkBeforeScanning', {
              fields: needsCheck.join(', '),
            })}
          </p>
          <Button
            variant="outline"
            className="justify-self-start"
            onClick={() => setCheckedKey(checkKey)}
          >
            {t('paymentPage.showGiroCode')}
          </Button>
        </>
      ) : (
        <>
          <GiroCode payload={result.payload} />
          <p className="text-sm text-muted-foreground">
            {t('paymentPage.giroCodeHint')}
          </p>
        </>
      )}
    </PaymentCard>
  )
}

/**
 * A reminder after a payment (#35): what was already paid in this case, and
 * the remainder PostFuchs suggests. It counts only after the user confirmed
 * it; until then the full amount of the reminder counts.
 */
function PaidInCaseNotice({
  payment,
  onConflict,
}: {
  payment: PaymentDetail
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation('payments')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const changing = useRef(false)
  const confirm = useMutation({
    networkMode: 'always',
    mutationFn: (remainderCents: number) =>
      sendWhenOnline(() =>
        paymentActions.confirmRemainder(
          client,
          payment.id,
          remainderCents,
          payment.amountCents,
        ),
      ),

    onSuccess: () => notify('ok', t('paymentPage.remainderConfirmed')),
    onError: (error) => notify('error', errorMessage(error)),
    onSettled: releaseChange,
  })
  const [withdrawing, setWithdrawing] = useState<string | null>(null)
  const withdraw = useMutation({
    networkMode: 'always',
    mutationFn: (stamp: string) =>
      sendWhenOnline(() =>
        paymentActions.withdrawRemainder(client, payment.id, stamp),
      ),
    onSuccess: () => {
      setWithdrawing(null)
      notify('ok', t('paymentPage.confirmationWithdrawn'))
    },
    onSettled: releaseChange,
    onError: (error) => {
      if (!isGoneOrChanged(error)) return
      setWithdrawing(null)
      onConflict(error)
      void refreshPayments(client)
    },
  })
  const paid = payment.paidInCase
  const remainder = payment.remainder
  if (!withdrawing && (payment.status !== 'offen' || (!paid && !remainder)))
    return null
  const money = (cents: number) => formatAmount(cents, payment.currency)
  const suggestion = paid?.suggestedRemainderCents ?? null
  const confirmed = remainder?.current === true
  const busy = confirm.isPending || withdraw.isPending
  function releaseChange() {
    changing.current = false
  }

  function startChange(mutate: () => void) {
    if (changing.current || busy) return
    changing.current = true
    mutate()
  }

  return (
    <PaymentCard
      tone={confirmed ? 'info' : 'warning'}
      title={
        confirmed
          ? t('paymentPage.remainingAmount', {
              amount: money(payment.payableCents),
            })
          : suggestion !== null
            ? t('paymentPage.likelyRemainingAmount', {
                amount: money(suggestion),
              })
            : paid
              ? t('paymentPage.paidSomething')
              : t('paymentPage.staleConfirmation')
      }
    >
      {paid && (
        <p>
          {suggestion !== null
            ? t('paymentPage.reminderPaidPart', {
                amount: money(payment.amountCents),
                paid: paidInCaseText(paid, payment.currency),
              })
            : t('paymentPage.alreadyPaidInCase', {
                amount: money(paid.paidCents),
                paid: paidInCaseText(paid, payment.currency),
              })}{' '}
          {paid.payments.length === 1 && (
            <RefLinks target={paid.payments[0]!} />
          )}
        </p>
      )}
      {paid && !paid.invoiceNumberMatches && (
        <p>{t('paymentPage.invoiceMismatch')}</p>
      )}
      {remainder && !remainder.current && (
        <p>
          {t('paymentPage.staleConfirmationHint', {
            date: formatReceived(remainder.confirmedAt),
            remaining: money(remainder.remainderCents),
            amount: money(remainder.basisCents),
          })}
        </p>
      )}
      {confirmed ? (
        <p className="wrap-anywhere">
          {t(
            remainder.confirmedBy
              ? 'paymentPage.confirmedRemainderBy'
              : 'paymentPage.confirmedRemainder',
            {
              name: remainder.confirmedBy,
              date: formatReceived(remainder.confirmedAt),
            },
          )}
        </p>
      ) : (
        suggestion !== null && (
          <>
            {payment.uncertain.includes('principal_amount') && (
              <p className="font-medium">
                {t('paymentPage.uncertainPrincipal')}
              </p>
            )}
            <p>
              {t('paymentPage.checkReminder', {
                amount: money(payment.amountCents),
              })}
            </p>
            <Button
              size="sm"
              className="mt-1 justify-self-start"
              disabled={busy}
              busy={confirm.isPending}
              busyLabel={t('paymentPage.confirming')}
              onClick={() => startChange(() => confirm.mutate(suggestion))}
            >
              {t('paymentPage.confirmRemainingAmount', {
                amount: money(suggestion),
              })}
            </Button>
          </>
        )
      )}
      {/* A confirmation can always be withdrawn, also one that no longer fits. */}
      {remainder && (
        <Button
          variant="outline"
          size="sm"
          className="mt-1 justify-self-start"
          disabled={busy}
          onClick={() => {
            withdraw.reset()
            setWithdrawing(payment.stamp)
          }}
        >
          {t('paymentPage.withdrawConfirmation')}
        </Button>
      )}
      <Dialog
        open={withdrawing !== null}
        onOpenChange={(open) => {
          if (!open && !changing.current && !withdraw.isPending)
            setWithdrawing(null)
        }}
      >
        <DialogContent closeDisabled={withdraw.isPending}>
          <DialogTitle>
            {t('paymentPage.withdrawConfirmationTitle')}
          </DialogTitle>
          <DialogDescription>
            {t('paymentPage.withdrawConfirmationHint')}
          </DialogDescription>
          <FormError
            message={withdraw.isError ? errorMessage(withdraw.error) : null}
          />
          <div className="flex flex-wrap justify-end gap-2">
            <DialogClose asChild>
              <Button variant="outline" disabled={withdraw.isPending}>
                {t('transferDetails.cancel')}
              </Button>
            </DialogClose>
            <Button
              disabled={!withdrawing}
              busy={withdraw.isPending}
              busyLabel={t('paymentPage.withdrawingConfirmation')}
              onClick={() =>
                withdrawing && startChange(() => withdraw.mutate(withdrawing))
              }
            >
              {t('paymentPage.withdrawConfirmation')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </PaymentCard>
  )
}
