import type { TransferRef } from '@postfuchs/shared'
import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { Button } from '@/components/ui/button'
import { formatAmount } from '@/lib/payments'
import { unassignedText } from '@/lib/transfers'

export function TransferAmounts({
  amountCents,
  assignedCents,
  currency,
  live = false,
}: Pick<TransferRef, 'amountCents' | 'assignedCents' | 'currency'> & {
  live?: boolean
}) {
  const { t } = useTranslation('payments')
  const separator = live ? ', ' : ' · '
  const difference = amountCents - assignedCents
  return (
    <p aria-live={live ? 'polite' : undefined} className="text-sm">
      <Trans
        t={t}
        i18nKey="transferDetails.amounts"
        values={{
          transferred: formatAmount(amountCents, currency),
          assigned: formatAmount(assignedCents, currency),
          separator,
        }}
        components={{
          difference: (
            <span
              className={
                difference !== 0
                  ? 'font-semibold text-amber-800 dark:text-amber-300'
                  : undefined
              }
            >
              {unassignedText(difference, currency)}
            </span>
          ),
        }}
      />
    </p>
  )
}

export function TransferPart({
  transfer,
  separateLink = false,
}: {
  transfer: TransferRef
  separateLink?: boolean
}) {
  const { t } = useTranslation('payments')
  const amount = formatAmount(transfer.amountCents, transfer.currency)
  const to = `/ueberweisungen/${transfer.id}`
  return separateLink ? (
    <Trans
      t={t}
      i18nKey="transferDetails.partWithLink"
      values={{ amount }}
      components={{ transferLink: <Link to={to} className="underline" /> }}
    />
  ) : (
    <Link to={to} className="underline">
      {t('transferDetails.part', { amount })}
    </Link>
  )
}

export function TransferNote({ note }: { note: string | null }) {
  const { t } = useTranslation('payments')
  if (!note) return null
  return (
    <p className="text-sm whitespace-pre-wrap wrap-anywhere">
      {t('transferDetails.note', { note })}
    </p>
  )
}

export function TransferAssignmentConfirmation({
  difference,
  currency,
  disabled,
  assigning = false,
  onConfirm,
  onCancel,
}: {
  difference: number
  currency: string
  disabled: boolean
  assigning?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const { t } = useTranslation('payments')
  return (
    <div className="grid min-w-0 gap-2">
      <p role="status" className="text-sm">
        {t('transferDetails.assignmentConfirmation', {
          difference: unassignedText(difference, currency),
        })}
      </p>
      <div className="flex flex-wrap gap-2">
        <Button
          disabled={disabled}
          busy={assigning}
          busyLabel={t('transferDetails.assigning')}
          onClick={onConfirm}
        >
          {t('transferDetails.assignAnyway')}
        </Button>
        <Button variant="outline" disabled={disabled} onClick={onCancel}>
          {t('transferDetails.cancel')}
        </Button>
      </div>
    </div>
  )
}
