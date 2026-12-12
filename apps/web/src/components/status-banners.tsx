import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link } from 'react-router'
import { AnalysisBanner } from '@/components/analysis-banner'
import { IngestionBanner } from '@/components/ingestion-banner'
import { BackupBanner, StorageBanner } from '@/components/storage-banners'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { aiSettingsOptions } from '@/lib/ai-settings'
import { backupOptions, storageOptions } from '@/lib/backup'
import { calendarOptions, hasCalendarWarning } from '@/lib/calendar-sync'
import { ingestionOptions } from '@/lib/ingestion'

/**
 * The notices above every signed-in page. On the first load they stay hidden
 * until all answers are in, and then appear together: otherwise the problems
 * notice could arrive last and push the key notice, with its link, away under
 * the reader's finger (#55). The queries never retry, so the wait usually
 * ends with the first answer or error; a request that hangs holds back the
 * other notice for at most `maxWait` milliseconds.
 *
 * The notices are mounted from the start and only hidden: mounting them later
 * would refetch a failed query at once, and while that runs it is pending
 * again. Once shown, they stay shown through later refreshes.
 */
const maxWait = 3000

export function StatusBanners() {
  const { t } = useTranslation('settings')
  const client = useQueryClient()
  const ingestion = useQuery(ingestionOptions(client))
  const rescanned = ingestion.data?.rescannedInTrash ?? 0
  const settings = useQuery(aiSettingsOptions(client))
  const storage = useQuery(storageOptions(client))
  const backup = useQuery(backupOptions(client))
  const calendar = useQuery(calendarOptions(client))
  const [shown, setShown] = useState(false)
  if (
    !shown &&
    !ingestion.isPending &&
    !settings.isPending &&
    !storage.isPending &&
    !backup.isPending &&
    !calendar.isPending
  )
    setShown(true)
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), maxWait)
    return () => clearTimeout(timer)
  }, [])
  return (
    <div hidden={!shown}>
      <StorageBanner />
      <IngestionBanner />
      {rescanned > 0 && (
        <div className="mx-auto max-w-page px-4 pt-3">
          <Alert role="region" aria-label={t('status.banners.rescanned.title')}>
            <AlertDescription>
              <p>
                {t('status.banners.rescanned.description', {
                  count: rescanned,
                })}
              </p>
              <Link
                to="/papierkorb"
                className="font-medium text-primary underline"
              >
                {t('status.banners.rescanned.openBin')}
              </Link>
            </AlertDescription>
          </Alert>
        </div>
      )}
      <AnalysisBanner />
      <BackupBanner />
      {hasCalendarWarning(calendar.data) && (
        <div className="mx-auto max-w-page px-4 pt-3">
          <Alert role="region" aria-label={t('status.banners.calendar.title')}>
            <AlertDescription>
              <p>{t('status.banners.calendar.description')}</p>
              <Link
                to="/einstellungen/kalender"
                className="font-medium text-primary underline"
              >
                {t('status.banners.calendar.openCalendar')}
              </Link>
            </AlertDescription>
          </Alert>
        </div>
      )}
    </div>
  )
}
