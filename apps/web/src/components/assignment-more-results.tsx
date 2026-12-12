import { useTranslation } from 'react-i18next'
export function AssignmentMoreResults({ count }: { count: number }) {
  const { t } = useTranslation('letter')
  if (count < 1) return null
  return (
    <p className="text-sm text-muted-foreground">
      {t('assignment.moreResults', { count })}
    </p>
  )
}
