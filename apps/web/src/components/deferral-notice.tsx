import { Trans, useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import type { PaymentDeferral } from '@postfuchs/shared'
import { formatDate, formatReceived } from '@/lib/documents'

export function DeferralNotice({
  deferral,
  dueDate,
  appointment,
}: {
  deferral: Pick<PaymentDeferral, 'state' | 'until' | 'newLetter'> | null
  dueDate: string | null
  appointment?: boolean
}) {
  const { t } = useTranslation('tasks')

  if (!deferral) return null
  const date = formatDate(deferral.until)
  const due = formatDate(dueDate)
  const newLetter = deferral.state === 'neuer-brief' ? deferral.newLetter : null
  if (!newLetter && deferral.state !== 'frist') return null

  return (
    <p className="rounded-md border border-amber-300 bg-amber-50 px-2 py-1 text-sm">
      {newLetter ? (
        <Trans
          t={t}
          i18nKey="deferralNotice.newLetter"
          values={{ date, arrived: formatReceived(newLetter.arrivedAt) }}
          components={{
            letterLink: (
              <Link
                to={`/ablage/${newLetter.documentId}`}
                className="underline"
              />
            ),
          }}
        />
      ) : due ? (
        t(
          appointment
            ? 'deferralNotice.appointmentOn'
            : 'deferralNotice.deadlineOn',
          { date, due },
        )
      ) : (
        t(
          appointment
            ? 'deferralNotice.appointment'
            : 'deferralNotice.deadline',
          { date },
        )
      )}
    </p>
  )
}
