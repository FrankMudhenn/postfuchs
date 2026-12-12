import type { LetterState } from '@postfuchs/shared'
import {
  ArrowRightLeftIcon,
  BanknoteIcon,
  CheckIcon,
  ListTodoIcon,
} from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { formatLocale } from '@/lib/i18n'
import { letterTaskPath } from '@/lib/tasks'
import { Badge } from './badge'

function formatLetterDate(day: string) {
  return new Intl.DateTimeFormat(formatLocale(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    timeZone: 'UTC',
  }).format(new Date(`${day}T00:00:00Z`))
}

export function LetterStateBadge({
  state,
  link = true,
  showDoneDate,
  title,
  paymentLinkState,
  returnTo,
}: {
  state: LetterState
  link?: boolean
  showDoneDate?: boolean
  title?: string
  paymentLinkState?: unknown
  returnTo?: unknown
}) {
  const { t } = useTranslation()
  if (!state) return null

  if (state.kind === 'done')
    return (
      <Badge variant={null} className="letter-state-done">
        <CheckIcon aria-hidden="true" className="size-4 shrink-0" />
        <span>
          {showDoneDate && state.doneOn
            ? t('letterState.doneOn', { date: formatLetterDate(state.doneOn) })
            : t('letterState.done')}
        </span>
      </Badge>
    )

  if (state.kind === 'replaced')
    return (
      <Badge className="bg-card-head text-muted-foreground">
        <ArrowRightLeftIcon aria-hidden="true" className="size-4 shrink-0" />
        <span>
          {t(
            state.caseOpen
              ? 'letterState.replacedPaymentOpen'
              : 'letterState.replacedDone',
          )}
        </span>
      </Badge>
    )

  const payment = state.kind === 'payment_open'
  const text = state.deferredUntil
    ? t(payment ? 'letterState.paymentDeferred' : 'letterState.taskDeferred', {
        date: formatLetterDate(state.deferredUntil),
      })
    : t(payment ? 'letterState.paymentOpen' : 'letterState.taskOpen')
  const Icon = payment ? BanknoteIcon : ListTodoIcon
  const content = (
    <>
      <Icon aria-hidden="true" className="size-4 shrink-0" />
      <span>{text}</span>
    </>
  )
  return (
    <Badge
      asChild={link}
      variant={payment ? 'destructive' : 'secondary'}
      className={
        state.deferredUntil
          ? 'border-current bg-transparent text-muted-foreground'
          : undefined
      }
    >
      {link ? (
        <Link
          to={
            payment
              ? `/zu-erledigen/${state.paymentId}`
              : letterTaskPath(state.taskDocumentId, state.taskId)
          }
          state={payment ? paymentLinkState : { returnTo }}
          className="hover:underline focus-visible:underline"
          aria-label={
            title
              ? t('letterState.linkLabel', { state: text, title })
              : undefined
          }
        >
          {content}
        </Link>
      ) : (
        content
      )}
    </Badge>
  )
}
