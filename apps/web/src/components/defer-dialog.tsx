import { useTranslation } from 'react-i18next'
import {
  backBeforeDeadline,
  shiftCalendarDay,
  maxDeferralReasonLength,
  type DeferResponse,
  type PaymentDefer,
  type PaymentListItem,
  type TaskItem,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { TriangleAlertIcon } from 'lucide-react'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { FormError } from '@/components/auth-form'
import { DialogHelp } from '@/components/dialog-help'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from '@/components/ui/dialog'
import { DateField } from '@/components/moment-fields'
import { Label } from '@/components/ui/label'
import { Textarea } from '@/components/ui/textarea'
import {
  errorMessage,
  isGoneOrChanged,
  isSeenConflict,
  type ApiError,
} from '@/lib/api'
import { formatDate, formatLetterAmount } from '@/lib/documents'
import { deferChoicesQuery, paymentActions, sumPayable } from '@/lib/payments'
import { taskActions, taskDaysLabel, taskKindKeys } from '@/lib/tasks'
import { sendWhenOnline } from '@/lib/offline-write'

export type DeferRequest = { payments: PaymentListItem[] } | { task: TaskItem }
type OnDeferred = (
  result: DeferResponse,
  until: string,
  request: DeferRequest,
) => void

export function DeferDialog({
  request,
  onClose,
  onDeferred,
  onConflict,
}: {
  request: DeferRequest | null
  onClose: () => void
  onDeferred: OnDeferred
  onConflict: (error: ApiError) => void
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
          <DeferForm
            setSubmitting={setSubmitting}
            request={request}
            onConflict={(error) => {
              onConflict(error)
              onClose()
            }}
            onDeferred={(result, until) => {
              onDeferred(result, until, request)
              onClose()
            }}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

const dateOptions = [
  { value: 'inAWeek', labelKey: 'defer.week' },
  { value: 'inAMonth', labelKey: 'defer.month' },
  { value: 'custom', labelKey: 'defer.custom' },
] as const

function DeferForm({
  setSubmitting,
  request,
  onDeferred,
  onConflict,
}: {
  setSubmitting: (value: boolean) => void
  request: DeferRequest
  onDeferred: (result: DeferResponse, until: string) => void
  onConflict: (error: ApiError) => void
}) {
  const { t } = useTranslation('tasks')

  const client = useQueryClient()
  const submitting = useRef(false)
  const id = useId()
  const choices = useQuery(deferChoicesQuery(client))
  const task = 'task' in request ? request.task : null
  const payments = 'payments' in request ? request.payments : []
  const [seen] = useState(() =>
    payments.map(({ id, deferral }) => ({
      id,
      deferredAt: deferral?.deferredAt ?? null,
    })),
  )
  const totals = sumPayable(payments)
  const total =
    totals.length > 0
      ? totals
          .map(({ amountCents, currency }) =>
            formatLetterAmount(amountCents, currency),
          )
          .join(' + ')
      : formatLetterAmount(0, 'EUR')
  const appointment = task?.kind === 'termin'
  const deferral = task
    ? task.deferral
    : payments.length === 1
      ? payments[0]?.deferral
      : null
  // "Zurückstellen ändern": starts from what is stored, so that a settled
  // deadline is not dropped by changing only the day.
  const current = deferral?.state === 'zurueckgestellt' ? deferral : null
  const [choice, setChoice] = useState<(typeof dateOptions)[number]['value']>(
    current ? 'custom' : 'inAWeek',
  )
  const [customDate, setCustomDate] = useState(current?.until ?? '')
  const [deadlineCleared, setDeadlineCleared] = useState(
    current?.deadlineCleared ?? false,
  )
  const [reason, setReason] = useState('')
  const [missingReason, setMissingReason] = useState(false)
  const defer = useMutation({
    networkMode: 'always',
    mutationFn: (
      body: Pick<PaymentDefer, 'until' | 'deadlineCleared' | 'reason'>,
    ) =>
      sendWhenOnline(() =>
        task
          ? taskActions.defer(client, {
              ids: [task.id],
              ...body,
              expectedDeferredAt: current?.deferredAt ?? null,
            })
          : paymentActions.defer(client, {
              ids: seen.map(({ id }) => id),
              ...body,
              seen,
            }),
      ),
    onSuccess: (result, { until }) => onDeferred(result, until),
    onSettled: () => {
      submitting.current = false
      setSubmitting(false)
    },
    onError: (error) => {
      if (isSeenConflict(error) || (!task && isGoneOrChanged(error)))
        onConflict(error)
    },
  })
  const dates = choices.data
  const until = choice === 'custom' ? customDate : (dates?.[choice] ?? '')
  const validDate = dates && until >= dates.tomorrow && until <= dates.latest
  const canSubmit =
    validDate && !choices.isFetching && !choices.isError && !defer.isPending
  // The server's rule (#88): back three days before an earlier due date.
  const dueDates = task ? [task.dueOn] : payments.map(({ dueDate }) => dueDate)
  const earlierDeadlines =
    until && dates
      ? dueDates.filter(
          (date): date is string =>
            date !== null &&
            backBeforeDeadline(date, until, dates.daysBeforeDeadline),
        )
      : []
  // Due so soon that it would be back at once (three days before it is today
  // or already past): the list would not change.
  const backAtOnce = dates
    ? earlierDeadlines.filter(
        (dueDate) =>
          shiftCalendarDay(dueDate, -dates.daysBeforeDeadline) <= dates.today,
      ).length
    : 0

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!canSubmit || submitting.current) return
    const trimmed = reason.trim()
    if (deadlineCleared && !trimmed) {
      setMissingReason(true)
      return
    }
    submitting.current = true
    setSubmitting(true)
    defer.mutate({
      until,
      deadlineCleared,
      reason: trimmed || null,
    })
  }

  return (
    <form className="grid min-w-0 gap-4" onSubmit={submit}>
      <DialogTitle>
        {task
          ? t('defer.taskTitle')
          : t('defer.paymentTitle', { count: payments.length })}
      </DialogTitle>
      <DialogDescription className={task ? 'wrap-anywhere' : undefined}>
        {task
          ? t('defer.taskDetails', {
              kind: t(taskKindKeys[task.kind]),
              title: task.title,
            })
          : t('defer.paymentDetails', { count: payments.length, total })}
      </DialogDescription>
      <DialogHelp topic="defer" />
      <fieldset
        disabled={!dates || defer.isPending}
        className="grid min-w-0 gap-2"
      >
        <legend className="mb-2 text-sm font-medium">{t('defer.until')}</legend>
        {dateOptions.map(({ value, labelKey }) => (
          <Label key={value} className="w-fit">
            <input
              type="radio"
              name={`${id}-until`}
              className="size-4 accent-primary"
              checked={choice === value}
              onChange={() => setChoice(value)}
            />
            {dates && value !== 'custom'
              ? t('defer.optionDate', {
                  label: t(labelKey),
                  date: formatDate(dates[value]),
                })
              : t(labelKey)}
          </Label>
        ))}
        {choice === 'custom' && dates && (
          <div className="grid gap-1.5">
            <Label htmlFor={`${id}-date`}>{t('defer.date')}</Label>
            <DateField
              id={`${id}-date`}
              min={dates.tomorrow}
              max={dates.latest}
              withoutToday
              value={customDate}
              onChange={setCustomDate}
            />
          </div>
        )}
      </fieldset>
      {dates && earlierDeadlines.length > 0 && (
        <Alert variant="destructive">
          <TriangleAlertIcon aria-hidden="true" />
          <AlertTitle>
            {appointment
              ? t('defer.appointmentFirst')
              : t('defer.deadlineFirst')}
          </AlertTitle>
          <AlertDescription>
            <p>
              {t(
                appointment
                  ? 'defer.earlyAppointment'
                  : task
                    ? 'defer.earlyTask'
                    : 'defer.earlyPayments',
                {
                  count: earlierDeadlines.length,
                  date: formatDate(earlierDeadlines[0]!),
                  days: taskDaysLabel(dates.daysBeforeDeadline),
                },
              )}
            </p>
            {backAtOnce > 0 && !deadlineCleared && (
              <p className="mt-1 font-medium">
                {t(
                  appointment
                    ? 'defer.appointmentStays'
                    : task
                      ? 'defer.taskStays'
                      : 'defer.earlyPaymentsStay',
                  {
                    count: earlierDeadlines.length,
                    remaining: t('defer.paymentsStay', { count: backAtOnce }),
                  },
                )}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
      <fieldset disabled={defer.isPending} className="grid min-w-0 gap-3">
        <Label className="items-start">
          <input
            type="checkbox"
            className="size-4 shrink-0 accent-primary"
            checked={deadlineCleared}
            onChange={(event) => {
              setDeadlineCleared(event.target.checked)
              setMissingReason(false)
            }}
          />
          {task ? t('defer.taskCleared') : t('defer.paymentCleared')}
        </Label>
        <div className="grid gap-1.5">
          <Label htmlFor={`${id}-reason`}>
            {deadlineCleared
              ? t('defer.reasonRequired')
              : t('defer.reasonOptional')}
          </Label>
          <Textarea
            id={`${id}-reason`}
            aria-describedby={`${id}-reason-hint`}
            aria-required={deadlineCleared}
            aria-invalid={missingReason}
            maxLength={maxDeferralReasonLength}
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              setMissingReason(false)
            }}
          />
          <p id={`${id}-reason-hint`} className="text-sm text-muted-foreground">
            {t('defer.reasonHint')}
          </p>
        </div>
      </fieldset>
      <FormError
        message={
          missingReason
            ? t('defer.missingReason')
            : defer.isError
              ? errorMessage(defer.error)
              : choices.isError
                ? errorMessage(choices.error)
                : null
        }
      />
      <Button
        type="submit"
        disabled={!canSubmit}
        busy={defer.isPending}
        busyLabel={t('defer.deferring')}
        className="justify-self-end"
      >
        {t('defer.submit')}
      </Button>
    </form>
  )
}
