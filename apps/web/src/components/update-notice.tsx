import { RefreshCw } from 'lucide-react'
import { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { updateWatch, useUpdateNotice } from '@/lib/app-update'

/**
 * Asks to reload after an update (#102), on every page including sign-in.
 * Shown when the page did not reload by itself (input or an upload would be
 * lost) or when an answer from the server no longer fits this page.
 */
export function UpdateNotice() {
  const { t } = useTranslation()
  const notice = useUpdateNotice()
  const [reloading, setReloading] = useState(false)
  if (notice === 'none') return null
  const outdated = notice === 'outdated'
  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert variant={outdated ? 'destructive' : 'default'}>
        <RefreshCw aria-hidden="true" />
        <AlertTitle>
          {outdated
            ? t('updateNotice.updated')
            : t('navigation.settingsUpdate')}
        </AlertTitle>
        <AlertDescription>
          <p>
            {outdated
              ? t('updateNotice.outdated')
              : t('updateNotice.available')}
          </p>
          <Button
            size="sm"
            className="mt-2"
            busy={reloading}
            busyLabel={t('updateNotice.reloading')}
            onClick={async () => {
              setReloading(true)
              try {
                await updateWatch.reloadNow()
              } finally {
                setReloading(false)
              }
            }}
          >
            {t('updateNotice.reload')}
          </Button>
        </AlertDescription>
      </Alert>
    </div>
  )
}
