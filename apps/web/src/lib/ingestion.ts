import {
  ingestionStatusSchema,
  type Intake,
  type IngestionProblem,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from '@/lib/api'
import { formatLocale } from '@/lib/i18n'
import { formatServerTime } from '@/lib/calendar'

export const ingestionKey = ['ingestion'] as const

export function ingestionOptions(client: QueryClient) {
  return queryOptions({
    queryKey: ingestionKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        ingestionStatusSchema,
        await apiFetch(client, '/api/ingestion', { signal }),
      ),
    retry: false,
    // A problem in the scan folder shows up within moments.
    refetchInterval: 10_000,
  })
}

const folderKeys = {
  scan: 'scan',
  privat: 'private',
  altbestand: 'oldLetters',
} as const satisfies Record<Intake, string>

export function folderName(folder: Intake | null) {
  return i18n.t(`inbox:folders.${folderKeys[folder ?? 'scan']}`)
}

type ProblemText = {
  title: string
  /** What is wrong, in plain words. */
  cause: string
  /** What to do about it, in one or two sentences. */
  action: string
  link?: { to: string; label: string }
}

const scannerLink = {
  to: '/einstellungen/scanner',
}

/** Cause and remedy of a problem, in words for someone who is no developer. */
export function problemText({
  kind,
  folder,
  count,
}: IngestionProblem): ProblemText {
  const locale = formatLocale()
  const name = folderName(folder)
  const handoverName = i18n.t('inbox:problems.handoverName')
  const letters = count ?? 0
  switch (kind) {
    case 'ingestion-stopped':
      return {
        title: i18n.t('inbox:problems.ingestionStopped.title'),
        cause: i18n.t('inbox:problems.ingestionStopped.cause'),
        action: i18n.t('inbox:problems.ingestionStopped.action'),
      }
    case 'scan-folder-unavailable':
      return {
        title: i18n.t('inbox:problems.scanFolderUnavailable.title', { name }),
        cause: i18n.t('inbox:problems.scanFolderUnavailable.cause', { name }),
        action: i18n.t('inbox:problems.scanFolderUnavailable.action'),
      }
    case 'scan-folder-unreadable':
      return {
        title: i18n.t('inbox:problems.scanFolderUnreadable.title', { name }),
        cause: i18n.t('inbox:problems.scanFolderUnreadable.cause', { name }),
        action: i18n.t('inbox:problems.scanFolderUnreadable.action'),
      }
    case 'handover-unusable':
      return {
        title: i18n.t('inbox:problems.handoverUnusable.title', { name }),
        cause: i18n.t('inbox:problems.handoverUnusable.cause', {
          handoverName,
          name,
        }),
        action: i18n.t('inbox:problems.handoverUnusable.action', {
          handoverName,
        }),
      }
    case 'handover-lost':
      return {
        title: i18n.t('inbox:problems.handoverLost.title', { name }),
        cause: i18n.t('inbox:problems.handoverLost.cause', {
          handoverName,
          name,
        }),
        action: i18n.t('inbox:problems.handoverLost.action'),
      }
    case 'unreadable':
      return {
        title: i18n.t('inbox:problems.unreadable.title'),
        cause: i18n.t('inbox:problems.unreadable.cause'),
        action: i18n.t('inbox:problems.unreadable.action'),
      }
    case 'not-movable':
      return {
        title: i18n.t('inbox:problems.notMovable.title'),
        cause: i18n.t('inbox:problems.notMovable.cause'),
        action: i18n.t('inbox:problems.notMovable.action'),
      }
    case 'link':
      return {
        title: i18n.t('inbox:problems.link.title'),
        cause: i18n.t('inbox:problems.link.cause'),
        action: i18n.t('inbox:problems.link.action'),
      }
    case 'hard-link':
      return {
        title: i18n.t('inbox:problems.hardLink.title'),
        cause: i18n.t('inbox:problems.hardLink.cause'),
        action: i18n.t('inbox:problems.hardLink.action'),
      }
    case 'folder':
      return {
        title: i18n.t('inbox:problems.folder.title'),
        cause: i18n.t('inbox:problems.folder.cause'),
        action: i18n.t('inbox:problems.folder.action'),
      }
    case 'special':
      return {
        title: i18n.t('inbox:problems.special.title'),
        cause: i18n.t('inbox:problems.special.cause'),
        action: i18n.t('inbox:problems.special.action'),
      }
    case 'archive-failed':
      return {
        title: i18n.t('inbox:problems.archiveFailed.title'),
        cause: i18n.t('inbox:problems.archiveFailed.cause'),
        action: i18n.t('inbox:problems.archiveFailed.action'),
      }
    case 'archive-no-room':
      return {
        title: i18n.t('inbox:problems.archiveNoRoom.title'),
        cause: i18n.t('inbox:problems.archiveNoRoom.cause'),
        action: i18n.t('inbox:problems.archiveNoRoom.action'),
        link: {
          to: '/einstellungen/speicher',
          label: i18n.t('inbox:problems.storageLink'),
        },
      }
    case 'ocr-waiting':
      return {
        title: i18n.t('inbox:problems.ocrWaiting.title'),
        cause: i18n.t('inbox:problems.ocrWaiting.cause', {
          count: letters,
          locale,
        }),
        action: i18n.t('inbox:problems.ocrWaiting.action'),
      }
    case 'scanner-login-failed':
      return {
        title: i18n.t('inbox:problems.scannerLoginFailed.title'),
        cause: i18n.t('inbox:problems.scannerLoginFailed.cause', {
          count: Math.max(1, letters),
          locale,
        }),
        action: i18n.t('inbox:problems.scannerLoginFailed.action'),
        link: { ...scannerLink, label: i18n.t('inbox:problems.scannerLink') },
      }
    case 'scanner-account-disabled':
      return {
        title: i18n.t('inbox:problems.scannerAccountDisabled.title'),
        cause: i18n.t('inbox:problems.scannerAccountDisabled.cause'),
        action: i18n.t('inbox:problems.scannerAccountDisabled.action'),
        link: { ...scannerLink, label: i18n.t('inbox:problems.scannerLink') },
      }
    case 'scanner-login-blocked':
      return {
        title: i18n.t('inbox:problems.scannerLoginBlocked.title'),
        cause: i18n.t('inbox:problems.scannerLoginBlocked.cause'),
        action: i18n.t('inbox:problems.scannerLoginBlocked.action'),
        link: { ...scannerLink, label: i18n.t('inbox:problems.scannerLink') },
      }
    case 'scanner-negotiation-failed':
      return {
        title: i18n.t('inbox:problems.scannerNegotiationFailed.title'),
        cause: i18n.t('inbox:problems.scannerNegotiationFailed.cause'),
        action: i18n.t('inbox:problems.scannerNegotiationFailed.action'),
        link: { ...scannerLink, label: i18n.t('inbox:problems.scannerLink') },
      }
    case 'scanner-file-too-large':
      return {
        title: i18n.t('inbox:problems.scannerFileTooLarge.title'),
        cause: i18n.t('inbox:problems.scannerFileTooLarge.cause'),
        action: i18n.t('inbox:problems.scannerFileTooLarge.action'),
      }
    case 'scanner-file-unsupported':
      return {
        title: i18n.t('inbox:problems.scannerFileUnsupported.title'),
        cause: i18n.t('inbox:problems.scannerFileUnsupported.cause'),
        action: i18n.t('inbox:problems.scannerFileUnsupported.action'),
      }
    case 'scanner-upload-aborted':
      return {
        title: i18n.t('inbox:problems.scannerUploadAborted.title'),
        cause: i18n.t('inbox:problems.scannerUploadAborted.cause'),
        action: i18n.t('inbox:problems.scannerUploadAborted.action'),
      }
    case 'scanner-disk-full':
      return {
        title: i18n.t('inbox:problems.scannerDiskFull.title'),
        cause: i18n.t('inbox:problems.scannerDiskFull.cause'),
        action: i18n.t('inbox:problems.scannerDiskFull.action'),
      }
    case 'scanner-folder-blocked':
      return {
        title: i18n.t('inbox:problems.scannerFolderBlocked.title'),
        cause: i18n.t('inbox:problems.scannerFolderBlocked.cause', {
          handoverName,
          name,
        }),
        action: i18n.t('inbox:problems.scannerFolderBlocked.action'),
      }
    case 'ocr-retrying':
      return {
        title: i18n.t('inbox:problems.ocrRetrying.title'),
        cause: i18n.t('inbox:problems.ocrRetrying.cause', {
          count: letters,
          locale,
        }),
        action: i18n.t('inbox:problems.ocrRetrying.action'),
      }
    case 'ocr-failed':
      return {
        title: i18n.t('inbox:problems.ocrFailed.title'),
        cause: i18n.t('inbox:problems.ocrFailed.cause', {
          count: letters,
          locale,
        }),
        action: i18n.t('inbox:problems.ocrFailed.action'),
        link: {
          to: '/ablage?status=fehler',
          label: i18n.t('inbox:problems.failedLettersLink'),
        },
      }
  }
}

export function formatTime(iso: string) {
  return formatServerTime(new Date(iso), {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}
