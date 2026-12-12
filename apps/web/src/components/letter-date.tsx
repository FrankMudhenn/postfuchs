import { Trans, useTranslation } from 'react-i18next'
import type { LetterDateState } from '@postfuchs/shared'
import { Badge } from '@/components/ui/badge'
import { formatDate, formatReceived, formatWeekday } from '@/lib/documents'
import { cn } from '@/lib/utils'

/**
 * The date of a letter, e.g. "Mo., 03.11.2026". An uncertain reading is
 * marked; without a readable letter date, the day it arrived stands in for
 * it (the same day the server sorts and filters by). `compact` drops the
 * weekday on narrow screens; `mark` false leaves the "unsicher" mark to the
 * surrounding field.
 */
export function LetterDate({
  letterDate,
  state,
  receivedAt,
  compact = false,
  mark = true,
}: {
  letterDate: string | null
  state: LetterDateState
  receivedAt: string
  compact?: boolean
  mark?: boolean
}) {
  const { t } = useTranslation('letter')
  if (state === 'eingang')
    return (
      <span>
        <Trans
          t={t}
          i18nKey="date.arrived"
          values={{
            date:
              letterDate !== null
                ? formatDate(letterDate)
                : formatReceived(receivedAt),
          }}
          components={{ note: <span className="text-muted-foreground" /> }}
        />
      </span>
    )
  const date = letterDate ?? ''
  const weekday = formatWeekday(date)
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2">
      <span className="whitespace-nowrap">
        {weekday && (
          <span className={cn(compact && 'hidden sm:inline')}>{weekday}, </span>
        )}
        {formatDate(date)}
      </span>
      {mark && state === 'unsicher' && (
        <Badge variant="destructive" className="px-2 py-0 text-xs">
          {t('date.uncertain')}
        </Badge>
      )}
    </span>
  )
}
