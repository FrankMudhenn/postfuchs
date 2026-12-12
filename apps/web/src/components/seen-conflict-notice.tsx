import { useTranslation } from 'react-i18next'
import { useEffect, useRef } from 'react'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import type { ApiError } from '@/lib/api'

export function SeenConflictNotice({
  error,
  onDismiss,
}: {
  error: ApiError | null
  onDismiss: () => void
}) {
  const { t } = useTranslation('letter')

  const notice = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (error) notice.current?.scrollIntoView?.({ block: 'nearest' })
  }, [error])

  return error ? (
    <Alert ref={notice} variant="destructive" role={undefined}>
      <AlertDescription className="gap-2 font-medium">
        <div role="alert">
          <p>{error.message}</p>
        </div>
        <Button type="button" variant="outline" size="sm" onClick={onDismiss}>
          {t('seenConflict.close')}
        </Button>
      </AlertDescription>
    </Alert>
  ) : null
}
