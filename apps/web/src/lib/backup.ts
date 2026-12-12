import {
  backupStatusSchema,
  storageStatusSchema,
  type BackupErrorKind,
  type BackupStatus,
  type BackupTargetKind,
  type StorageRole,
} from '@postfuchs/shared'
import { queryOptions, type QueryClient } from '@tanstack/react-query'
import i18n from 'i18next'
import { apiFetch, parseResponse } from '@/lib/api'
import { formatServerTime } from '@/lib/calendar'
import { formatLocale } from '@/lib/i18n'

const storageKey = ['storage'] as const
export const backupKey = ['backup'] as const

export function storageOptions(client: QueryClient) {
  return queryOptions({
    queryKey: storageKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        storageStatusSchema,
        await apiFetch(client, '/api/storage', { signal }),
      ),
    retry: false,
    // While the first measurement is pending, ask again soon.
    refetchInterval: (query) =>
      query.state.data?.measuredAt === null &&
      !query.state.data.archiveMeasureFailed
        ? 3_000
        : 5 * 60_000,
  })
}

export function backupOptions(client: QueryClient) {
  return queryOptions({
    queryKey: backupKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        backupStatusSchema,
        await apiFetch(client, '/api/backup', { signal }),
      ),
    retry: false,
    // While a backup runs, its progress shows up within moments.
    refetchInterval: (query) =>
      query.state.data?.running ? 2_000 : 5 * 60_000,
  })
}

const units = ['byte', 'kilobyte', 'megabyte', 'gigabyte', 'terabyte'] as const

/** Decimal file sizes, as file managers show them. */
export function formatBytes(bytes: number) {
  let value = bytes
  let unit = 0
  while (value >= 1000 && unit < units.length - 1) {
    value /= 1000
    unit += 1
  }
  const digits = unit === 0 || value >= 100 ? 0 : 1
  return `${value.toLocaleString(formatLocale(), {
    maximumFractionDigits: digits,
    minimumFractionDigits: 0,
  })} ${i18n.t(`storage:format.units.${units[unit]!}`, { count: value })}`
}

const roleNames = {
  archiv: 'roles.archive',
  daten: 'roles.database',
  eingang: 'roles.scanFolder',
  'eingang-privat': 'roles.privateScanFolder',
  'eingang-altbestand': 'roles.oldLettersScanFolder',
} as const satisfies Record<StorageRole, string>

export function rolesText(roles: readonly StorageRole[]) {
  return roles.map((role) => i18n.t(`storage:${roleNames[role]}`)).join(', ')
}

/** "November 2026" for "2026-11". */
export function monthText(month: string) {
  const [year, number] = month.split('-').map(Number)
  return new Date(year!, number! - 1, 1).toLocaleDateString(formatLocale(), {
    month: 'long',
    year: 'numeric',
  })
}

const errorTexts = {
  'not-configured': 'errors.notConfigured',
  'not-home-network': 'errors.notHomeNetwork',
  'password-unreadable': 'errors.passwordUnreadable',
  unreachable: 'errors.unreachable',
  timeout: 'errors.timeout',
  'login-failed': 'errors.loginFailed',
  'host-key-unconfirmed': 'errors.hostKeyUnconfirmed',
  'host-key-changed': 'errors.hostKeyChanged',
  'negotiation-failed': 'errors.negotiationFailed',
  'share-missing': 'errors.shareMissing',
  'encryption-unavailable': 'errors.encryptionUnavailable',
  'certificate-unconfirmed': 'errors.certificateUnconfirmed',
  'certificate-changed': 'errors.certificateChanged',
  redirected: 'errors.redirected',
  'unencrypted-not-allowed': 'errors.unencryptedNotAllowed',
  'target-missing': 'errors.targetMissing',
  'target-not-writable': 'errors.targetNotWritable',
  'target-full': 'errors.targetFull',
  'source-unreadable': 'errors.sourceUnreadable',
  'database-copy-failed': 'errors.databaseCopyFailed',
  interrupted: 'errors.interrupted',
  failed: 'errors.failed',
} as const satisfies Record<BackupErrorKind, string>

export function backupErrorText(
  kind: BackupErrorKind,
  target: BackupTargetKind | null,
) {
  if (target === 'ftp' && kind === 'encryption-unavailable')
    return i18n.t('storage:errors.ftpEncryptionUnavailable')
  if (target === 'smb' && kind === 'target-missing')
    return i18n.t('storage:errors.smbFolderMissing')
  if ((target === 'webdav' || target === 'ftp') && kind === 'target-missing')
    return i18n.t('storage:errors.remoteFolderMissing')
  if (target === 'smb' && kind === 'target-not-writable')
    return i18n.t('storage:errors.smbFolderNotWritable')
  return i18n.t(`storage:${errorTexts[kind]}`)
}

/** Date and time on the server's clock, e.g. "23.11.2026, 03:00". */
export function formatDateTime(iso: string) {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return i18n.t('storage:format.invalidDate')
  return formatServerTime(date, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })
}

/** Title and text of the notice shown on every page, if any. */
export function backupNoticeText(status: BackupStatus) {
  const notice = backupProblem(status)
  if (!status.restorePending) return notice
  const reminder = status.enabled
    ? i18n.t('storage:notices.afterRestore.incomplete')
    : i18n.t('storage:notices.afterRestore.disabled')
  return notice
    ? { title: notice.title, text: `${notice.text} ${reminder}` }
    : { title: i18n.t('storage:notices.afterRestore.title'), text: reminder }
}

function backupProblem(status: BackupStatus) {
  const notice = status.notice
  if (!notice) return undefined
  const last = notice.lastSuccessAt
    ? i18n.t('storage:notices.lastSuccess', {
        date: formatDateTime(notice.lastSuccessAt),
      })
    : ''
  switch (notice.kind) {
    case 'host-key-changed':
      return {
        title: i18n.t('storage:notices.hostKeyChanged.title'),
        text: i18n.t('storage:notices.hostKeyChanged.message', { last }),
      }
    case 'password-unreadable':
      return {
        title: i18n.t('storage:notices.passwordUnreadable.title'),
        text: i18n.t('storage:notices.passwordUnreadable.message', { last }),
      }
    case 'encryption-unavailable':
      return {
        title: i18n.t('storage:notices.encryptionUnavailable.title'),
        text: i18n.t('storage:notices.encryptionUnavailable.message', { last }),
      }
    case 'certificate-changed':
      return {
        title: i18n.t('storage:notices.certificateChanged.title'),
        text: i18n.t('storage:notices.certificateChanged.message', { last }),
      }
    case 'certificate-unconfirmed':
      return {
        title: i18n.t('storage:notices.certificateUnconfirmed.title'),
        text: i18n.t('storage:notices.certificateUnconfirmed.message', {
          last,
        }),
      }
    case 'too-old':
      return {
        title: i18n.t('storage:notices.tooOld.title'),
        text: i18n.t('storage:notices.tooOld.message', {
          count: status.warnAfterDays,
          last,
        }),
      }
    case 'never':
      return {
        title: i18n.t('storage:notices.never.title'),
        text: i18n.t('storage:notices.never.message', {
          count: status.warnAfterDays,
        }),
      }
    case 'prune-held':
      return {
        title: i18n.t('storage:notices.pruneHeld.title'),
        text: i18n.t('storage:notices.pruneHeld.message', { last }),
      }
    case 'prune-held-listing':
      return {
        title: i18n.t('storage:notices.pruneHeldListing.title'),
        text: i18n.t('storage:notices.pruneHeldListing.message', { last }),
      }
    case 'prune-held-own':
      return {
        title: i18n.t('storage:notices.pruneHeldOwn.title'),
        text: i18n.t('storage:notices.pruneHeldOwn.message', { last }),
      }
  }
}
