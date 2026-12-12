import { Trans, useTranslation } from 'react-i18next'
import type { CrossedReminderHint, SettledPaymentRef } from '@postfuchs/shared'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { InfoIcon } from 'lucide-react'
import { useRef } from 'react'
import { Link } from 'react-router'
import { FormError } from '@/components/auth-form'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { errorMessage, isGoneOrChanged, type ApiError } from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { formatDate, formatLetterAmount } from '@/lib/documents'
import {
  paymentActions,
  refreshPayments,
  type CrossedReminderAction,
} from '@/lib/payments'
import { cn } from '@/lib/utils'

type Props = ({ hint: CrossedReminderHint } | { openedPaymentId: number }) & {
  onConflict?: (error: ApiError) => void
  onError?: (message: string) => void
}

export function CrossedReminderNotice(props: Props) {
  const { t } = useTranslation('letter')

  const client = useQueryClient()
  const hint = 'hint' in props ? props.hint : null
  const id =
    'hint' in props ? props.hint.reminderPaymentId : props.openedPaymentId
  const changing = useRef(false)
  const change = useMutation({
    networkMode: 'always',
    mutationFn: (action: CrossedReminderAction) =>
      sendWhenOnline(() =>
        paymentActions.changeCrossedReminder(client, id, action),
      ),

    onSettled: () => {
      changing.current = false
    },
    onError: (error) => {
      if (!isGoneOrChanged(error)) {
        props.onError?.(errorMessage(error))
        return
      }
      if (props.onConflict) props.onConflict(error)
      else props.onError?.(errorMessage(error))
      void refreshPayments(client)
    },
  })
  function start(action: CrossedReminderAction) {
    if (changing.current) return
    changing.current = true
    change.mutate(action)
  }

  const visible = hint !== null && !hint.dismissed

  return (
    <Alert
      role="group"
      className={cn(visible && 'border-amber-300 bg-amber-50')}
    >
      <InfoIcon aria-hidden="true" />
      <AlertDescription>
        {visible ? (
          <>
            <p className="text-foreground">
              {t('crossedReminder.title')}{' '}
              {hint.remainderCents === null
                ? t('crossedReminder.checkFees')
                : t('crossedReminder.possibleFees', {
                    amount: formatLetterAmount(
                      hint.remainderCents,
                      hint.currency,
                    ),
                  })}
            </p>
            <CrossedReminderDetails hint={hint} />
            {hint.remainderCents !== null && !hint.invoiceNumberMatches && (
              <p className="text-xs">{t('crossedReminder.checkInvoice')}</p>
            )}
            {hint.remainderCents === null && (
              <p className="text-xs">
                {t('crossedReminder.fullAmount', {
                  amount: formatLetterAmount(hint.amountCents, hint.currency),
                })}
              </p>
            )}
            <div className="mt-1 flex flex-wrap gap-2">
              <Button
                variant="outline"
                size="sm"
                disabled={change.isPending}
                busy={change.isPending && change.variables.kind === 'open'}
                busyLabel={t('crossedReminder.opening')}
                onClick={() =>
                  start({
                    kind: 'open',
                    body: {
                      amountCents: hint.amountCents,
                      remainderCents: hint.remainderCents,
                    },
                  })
                }
              >
                {hint.remainderCents === null
                  ? t('crossedReminder.openReminder')
                  : t('crossedReminder.openRemainder')}
              </Button>
              <Button
                variant="ghost"
                size="sm"
                disabled={change.isPending}
                busy={change.isPending && change.variables.kind === 'dismiss'}
                busyLabel={t('crossedReminder.hiding')}
                onClick={() =>
                  start({
                    kind: 'dismiss',
                    body: {
                      amountCents: hint.amountCents,
                      remainderCents: hint.remainderCents,
                    },
                  })
                }
              >
                {t('crossedReminder.done')}
              </Button>
            </div>
          </>
        ) : (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <p>
              {hint ? t('crossedReminder.hidden') : t('crossedReminder.opened')}
            </p>
            <Button
              variant="outline"
              size="sm"
              disabled={change.isPending}
              busy={
                change.isPending &&
                change.variables.kind === (hint ? 'restore' : 'undo')
              }
              busyLabel={
                hint
                  ? t('crossedReminder.showing')
                  : t('crossedReminder.undoing')
              }
              onClick={() => start({ kind: hint ? 'restore' : 'undo' })}
            >
              {hint
                ? t('crossedReminder.showAgain')
                : t('crossedReminder.undo')}
            </Button>
          </div>
        )}
        <FormError
          message={
            !props.onError &&
            change.isError &&
            !(props.onConflict && isGoneOrChanged(change.error))
              ? errorMessage(change.error)
              : null
          }
        />
      </AlertDescription>
    </Alert>
  )
}

function CrossedReminderDetails({ hint }: { hint: CrossedReminderHint }) {
  const { t } = useTranslation('letter')

  return (
    <p className="text-xs">
      <Trans
        t={t}
        i18nKey="crossedReminder.details"
        values={{
          reminder: hint.letterDate
            ? t('crossedReminder.reminderOn', {
                date: formatDate(hint.letterDate),
              })
            : t('crossedReminder.reminder'),
          amount: formatLetterAmount(hint.amountCents, hint.currency),
        }}
        components={{
          letterLink: (
            <Link to={`/ablage/${hint.documentId}`} className="underline" />
          ),
          paid: <PaidDetails hint={hint} />,
        }}
      />
    </p>
  )
}

function PaidDetails({ hint }: { hint: CrossedReminderHint }) {
  if (hint.paid.length === 1) return <PaidLink payment={hint.paid[0]!} />
  return (
    <>
      {formatLetterAmount(hint.paidCents, hint.currency)}
      {hint.paid.length > 0 && (
        <>
          {' ('}
          {hint.paid.map((payment, index) => (
            <span key={payment.paymentId}>
              {index > 0 && ', '}
              <PaidLink payment={payment} />
            </span>
          ))}
          {')'}
        </>
      )}
    </>
  )
}

function PaidLink({ payment }: { payment: SettledPaymentRef }) {
  const { t } = useTranslation('letter')

  return (
    <Link to={`/zu-erledigen/${payment.paymentId}`} className="underline">
      {payment.paidAt
        ? t('crossedReminder.paidOn', {
            amount: formatLetterAmount(payment.paidCents, payment.currency),
            date: formatDate(payment.paidAt),
          })
        : t('crossedReminder.paidWithoutDate', {
            amount: formatLetterAmount(payment.paidCents, payment.currency),
          })}
    </Link>
  )
}
