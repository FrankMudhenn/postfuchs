import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DatabaseBackup, HardDrive } from 'lucide-react'
import { useId } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, useLocation } from 'react-router'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import {
  backupNoticeText,
  backupOptions,
  formatBytes,
  rolesText,
  storageOptions,
} from '@/lib/backup'

const pagePath = '/einstellungen/speicher'

function PageLink() {
  const { t } = useTranslation('storage')
  return (
    <Link to={pagePath} className="font-medium text-primary underline">
      {t('banners.pageLink')}
    </Link>
  )
}

/**
 * Tells every signed-in page that the server is running out of room (#69),
 * before letters are refused, and once they are.
 */
export function StorageBanner() {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const titleId = useId()
  const { pathname } = useLocation()
  const storage = useQuery(storageOptions(client))
  const status = storage.data
  if (!status || status.level === 'ok') return null
  const tight = status.volumes.filter((volume) => volume.level !== 'ok')
  // Archive or database full stops every way in; a full scan folder drive
  // only the ways through that folder.
  const everything = tight.some(
    (volume) =>
      volume.level === 'full' &&
      (volume.roles.includes('archiv') || volume.roles.includes('daten')),
  )
  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert
        role="region"
        aria-labelledby={titleId}
        variant={status.level === 'full' ? 'destructive' : 'default'}
      >
        <HardDrive aria-hidden="true" />
        <AlertTitle id={titleId}>
          {status.level !== 'full'
            ? t('banners.lowSpace')
            : everything
              ? t('banners.full')
              : t('banners.scanFolderFull')}
        </AlertTitle>
        <AlertDescription>
          <ul className="grid gap-1">
            {tight.map((volume) => (
              <li key={volume.roles.join()}>
                {t('banners.freeSpace', {
                  roles: rolesText(volume.roles),
                  free:
                    volume.freeBytes === null
                      ? t('space.unknown')
                      : formatBytes(volume.freeBytes),
                })}
              </li>
            ))}
          </ul>
          <p>
            {status.level !== 'full'
              ? t('banners.lowSpaceHelp', {
                  reserve: formatBytes(status.reserveBytes),
                })
              : everything
                ? t('banners.fullHelp', {
                    reserve: formatBytes(status.reserveBytes),
                  })
                : t('banners.scanFolderFullHelp', {
                    reserve: formatBytes(status.reserveBytes),
                  })}
          </p>
          {pathname !== pagePath && <PageLink />}
        </AlertDescription>
      </Alert>
    </div>
  )
}

/** Tells every signed-in page that the backup is overdue or stopped (#69). */
export function BackupBanner() {
  // Re-renders the banner when the language changes; its texts come from i18n.t.
  useTranslation('storage')
  const client = useQueryClient()
  const titleId = useId()
  const { pathname } = useLocation()
  const backup = useQuery(backupOptions(client))
  const text = backup.data ? backupNoticeText(backup.data) : undefined
  if (!text) return null
  return (
    <div className="mx-auto max-w-page px-4 pt-3">
      <Alert role="region" aria-labelledby={titleId}>
        <DatabaseBackup aria-hidden="true" />
        <AlertTitle id={titleId}>{text.title}</AlertTitle>
        <AlertDescription>
          <p>{text.text}</p>
          {pathname !== pagePath && <PageLink />}
        </AlertDescription>
      </Alert>
    </div>
  )
}
