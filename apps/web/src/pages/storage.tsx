import {
  backupBounds,
  backupRetentionBounds,
  backupCertificateSchema,
  backupCertificateWays,
  backupCheckResultSchema,
  backupDefaults,
  backupEncryptions,
  backupHostKeySchema,
  backupStatusSchema,
  backupWayTraits,
  type BackupCertificate,
  type BackupCertificateWay,
  type BackupEncryption,
  type BackupHostKey,
  type BackupRemoteStatus,
  type BackupRemoteUpdate,
  type BackupSettingsUpdate,
  type BackupSettingsPatch,
  type BackupStatus,
  type BackupTargetKind,
  type StorageStatus,
} from '@postfuchs/shared'
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
} from '@tanstack/react-query'
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type SubmitEvent,
} from 'react'
import i18n from 'i18next'
import { Trans, useTranslation } from 'react-i18next'
import backupOk from '@/assets/backup-ok.webp'
import { FormError } from '@/components/auth-form'
import { LeaveGuard } from '@/components/leave-guard'
import { useSaveNotice } from '@/components/save-notice'
import {
  InstantSaveNote,
  PartFooter,
  SettingRow,
  SettingsPageFrame,
  SettingsPart,
} from '@/components/settings-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  apiFetch,
  errorMessage,
  parseResponse,
  useCredentialMutation,
} from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import {
  backupErrorText,
  backupKey,
  backupNoticeText,
  backupOptions,
  formatBytes,
  formatDateTime,
  monthText,
  rolesText,
  storageOptions,
} from '@/lib/backup'
import { formatLocale } from '@/lib/i18n'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'

function isCertificateWay(
  target: BackupTargetKind | null,
): target is BackupCertificateWay {
  return target === 'webdav' || target === 'ftp'
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">{children}</CardContent>
    </Card>
  )
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="min-w-0 font-medium wrap-anywhere">{children}</dd>
    </div>
  )
}

const levelBadge = {
  ok: { labelKey: 'space.level.ok', variant: 'secondary' },
  warning: { labelKey: 'space.level.warning', variant: 'default' },
  full: { labelKey: 'space.level.full', variant: 'destructive' },
} as const

function Storage({ status }: { status: StorageStatus }) {
  const { t } = useTranslation('storage')
  const archiveDrive = status.volumes.find((volume) =>
    volume.roles.includes('archiv'),
  )
  const monthsLeft =
    archiveDrive?.freeBytes && status.averageMonthlyBytes
      ? Math.floor(
          Math.max(0, archiveDrive.freeBytes - status.reserveBytes) /
            status.averageMonthlyBytes,
        )
      : undefined
  return (
    <Section title={t('space.title')}>
      <ul className="grid gap-3">
        {status.volumes.map((volume) => (
          <li key={volume.roles.join()} className="grid gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{rolesText(volume.roles)}</span>
              <Badge variant={levelBadge[volume.level].variant}>
                {t(levelBadge[volume.level].labelKey)}
              </Badge>
            </div>
            <span className="text-sm">
              {volume.freeBytes === null || volume.totalBytes === null
                ? t('space.driveUnavailable')
                : t('space.freeOf', {
                    free: formatBytes(volume.freeBytes),
                    total: formatBytes(volume.totalBytes),
                  })}
            </span>
          </li>
        ))}
      </ul>
      {status.archiveMeasureFailed && (
        <Alert>
          <AlertDescription>
            <p>{t('space.measureFailed')}</p>
            {status.measuredAt && (
              <p>
                {t('space.lastMeasurement', {
                  date: formatDateTime(status.measuredAt),
                })}
              </p>
            )}
          </AlertDescription>
        </Alert>
      )}
      <dl className="grid gap-3 sm:grid-cols-2">
        <Fact label={t('space.archiveLetters')}>
          {status.archiveBytes !== null
            ? formatBytes(status.archiveBytes)
            : status.archiveMeasureFailed
              ? '–'
              : t('space.measuring')}
        </Fact>
        <Fact label={t('space.database')}>
          {status.databaseBytes === null
            ? '–'
            : formatBytes(status.databaseBytes)}
        </Fact>
        <Fact label={t('space.averageGrowth')}>
          {status.averageMonthlyBytes === null
            ? status.archiveMeasureFailed && status.measuredAt === null
              ? '–'
              : t('space.noFullMonth')
            : formatBytes(status.averageMonthlyBytes)}
        </Fact>
        {monthsLeft !== undefined && (
          <Fact label={t('space.timeLeft')}>
            {monthsLeft >= 120
              ? t('space.overTenYears')
              : t('space.monthsLeft', { count: monthsLeft })}
          </Fact>
        )}
      </dl>
      {status.months.length > 0 && (
        <table className="w-full text-sm">
          <caption className="text-left text-muted-foreground">
            {t('space.monthlyLetters')}
          </caption>
          <thead>
            <tr>
              <th scope="col" className="text-left font-medium">
                {t('space.month')}
              </th>
              <th scope="col" className="text-right font-medium">
                {t('space.size')}
              </th>
            </tr>
          </thead>
          <tbody>
            {status.months.map((month) => (
              <tr key={month.month}>
                <td>{monthText(month.month)}</td>
                <td className="text-right">{formatBytes(month.bytes)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="text-sm text-muted-foreground">
        {t('space.thresholds', {
          warning: formatBytes(status.warnBytes),
          reserve: formatBytes(status.reserveBytes),
        })}
      </p>
    </Section>
  )
}

/**
 * Saves a change; the backup routes answer with the whole status. Unless the
 * answer itself is applied (`applyStatus`), the lock lasts until the status
 * is reloaded, as before: e.g. „Jetzt sichern“ answers 202 while the status
 * still shows no run, and a second click could start another one.
 */
function useBackupChange<T>(
  request: (body: T) => Promise<unknown>,
  applyStatus?: (status: BackupStatus) => void,
) {
  const client = useQueryClient()
  const active = useRef(false)
  const mutation = useMutation({
    networkMode: 'always',
    mutationFn: async (body: T) =>
      parseResponse(
        backupStatusSchema,
        await sendWhenOnline(() => request(body)),
      ),
    onSuccess: (status) => {
      const reloaded = client.invalidateQueries({
        queryKey: backupKey,
        exact: true,
      })
      if (!applyStatus) return reloaded
      applyStatus(status)
    },
  })

  async function trigger(body: T, onSuccess?: () => void) {
    if (active.current) return
    active.current = true
    try {
      await mutation.mutateAsync(body)
      onSuccess?.()
    } catch {
      // The mutation exposes the error to the page.
    } finally {
      active.current = false
    }
  }

  return { ...mutation, trigger }
}

const backupCheckKey = ['backup-check'] as const

function useBackupCheck() {
  const client = useQueryClient()
  const busy = useIsMutating({ mutationKey: backupCheckKey }) > 0
  const resetAfterCheck = useRef(false)
  const check = useMutation({
    mutationKey: backupCheckKey,
    networkMode: 'always',
    mutationFn: async () =>
      parseResponse(
        backupCheckResultSchema,
        await sendWhenOnline(() =>
          apiFetch(client, '/api/backup/check', { method: 'POST' }),
        ),
      ),
    // The lock ends with the check's answer, not with reloading the status.
    onSettled: () => void client.invalidateQueries({ queryKey: backupKey }),
  })
  const { reset } = check
  useLayoutEffect(() => {
    if (busy || !resetAfterCheck.current) return
    resetAfterCheck.current = false
    reset()
  }, [busy, reset])

  return {
    ...check,
    busy,
    reset: () => {
      // Saving a new destination invalidates the old connection result.
      if (client.isMutating({ mutationKey: backupCheckKey })) {
        resetAfterCheck.current = true
      } else {
        reset()
      }
    },
  }
}

function useCertificateConfirmation() {
  const client = useQueryClient()
  return useBackupChange(
    (body: { target: BackupCertificateWay; fingerprint: string }) =>
      apiFetch(client, '/api/backup/certificate/confirm', {
        method: 'POST',
        body,
      }),
  )
}

function backupOverviewState(status: BackupStatus) {
  const notice = backupNoticeText(status)
  const certificateWay = isCertificateWay(status.target)
    ? status[status.target]
    : null
  const unencryptedSmb = status.target === 'smb' && status.smb?.allowUnencrypted
  const unencryptedTransfer =
    certificateWay?.encryption === 'none' && certificateWay.allowUnencrypted
  const showSuccessImage =
    status.enabled &&
    status.lastRun?.status === 'success' &&
    // After a change of destination the last run may belong to the old one.
    status.lastSuccess !== null &&
    notice === undefined &&
    // Repaired copies show a warning too (see the alert below).
    (status.damagedCopies?.remaining ?? 0) === 0 &&
    (status.damagedCopies?.repaired ?? 0) === 0 &&
    !unencryptedSmb &&
    !unencryptedTransfer

  return { notice, unencryptedSmb, unencryptedTransfer, showSuccessImage }
}

function BackupOverview({
  status,
  storage,
  check,
}: {
  status: BackupStatus
  storage: StorageStatus | undefined
  check: ReturnType<typeof useBackupCheck>
}) {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const run = useBackupChange(() =>
    apiFetch(client, '/api/backup/run', { method: 'POST' }),
  )
  const archiveDrive = storage?.volumes.find((volume) =>
    volume.roles.includes('archiv'),
  )
  const { notice, unencryptedSmb, unencryptedTransfer, showSuccessImage } =
    backupOverviewState(status)
  const damage = status.damagedCopies
  const last = status.lastRun
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('overview.title')}</CardTitle>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            busy={run.isPending || status.running !== null}
            busyLabel={t('overview.running')}
            onClick={() => run.trigger(undefined)}
          >
            {t('overview.run')}
          </Button>
          <Button
            type="button"
            variant="outline"
            busy={check.busy}
            busyLabel={t('overview.checking')}
            onClick={() => check.mutate()}
          >
            {t('overview.check')}
          </Button>
        </div>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-y-3 md:grid-cols-4 md:divide-x md:divide-border md:[&>div]:px-4 md:[&>div:first-child]:pl-0 md:[&>div:last-child]:pr-0">
          <Fact label={t('overview.daily')}>
            <Badge variant={status.enabled ? 'success' : 'secondary'}>
              <span aria-hidden="true">{status.enabled ? '✓' : '✕'}</span>
              {onOff(status.enabled)}
            </Badge>
          </Fact>
          <Fact label={t('overview.lastSuccess')}>
            <div className="flex items-center gap-3">
              <span>
                {status.lastSuccess?.finishedAt
                  ? formatDateTime(status.lastSuccess.finishedAt)
                  : t('overview.noSuccess')}
              </span>
              {showSuccessImage && (
                <img
                  src={backupOk}
                  width="224"
                  height="168"
                  alt=""
                  className="h-auto w-20 shrink-0"
                />
              )}
            </div>
          </Fact>
          <Fact label={t('overview.nextAttempt')}>
            {status.running
              ? t('overview.inProgress')
              : status.nextAttemptAt
                ? formatDateTime(status.nextAttemptAt)
                : status.enabled
                  ? t('overview.notScheduled')
                  : t('overview.disabled')}
          </Fact>
          <Fact label={t('overview.letterSpace')}>
            {archiveDrive ? (
              <span className="flex flex-wrap items-center gap-2">
                {archiveDrive.freeBytes === null
                  ? t('space.driveUnavailable')
                  : t('space.free', {
                      free: formatBytes(archiveDrive.freeBytes),
                    })}
                <Badge variant={levelBadge[archiveDrive.level].variant}>
                  {t(levelBadge[archiveDrive.level].labelKey)}
                </Badge>
              </span>
            ) : (
              '–'
            )}
          </Fact>
        </dl>

        {notice && (
          <Alert variant="destructive">
            <AlertDescription>
              <p className="font-medium">{notice.title}</p>
              <p>{notice.text}</p>
            </AlertDescription>
          </Alert>
        )}
        {unencryptedSmb && (
          <Alert variant="destructive">
            <AlertDescription>
              <p>{t('overview.smbUnencrypted')}</p>
            </AlertDescription>
          </Alert>
        )}
        {unencryptedTransfer && (
          <Alert variant="destructive">
            <AlertDescription>
              <p>{t('overview.transferUnencrypted')}</p>
            </AlertDescription>
          </Alert>
        )}
        {damage && (damage.remaining > 0 || damage.repaired > 0) && (
          <Alert variant="destructive">
            <AlertDescription>
              {damage.remaining > 0 && (
                <p>
                  {t('overview.damageRemaining', {
                    count: damage.remaining,
                    date: formatDateTime(damage.foundAt),
                  })}
                </p>
              )}
              {damage.repaired > 0 && (
                <p>
                  {t('overview.damageRepaired', { count: damage.repaired })}
                </p>
              )}
              <p>{t('overview.scrubbing')}</p>
            </AlertDescription>
          </Alert>
        )}
        {status.lastSuccess && (
          <dl>
            <Fact label={t('overview.lastSnapshot')}>
              {/* The database copy is uploaded like the files of the archive. */}
              {t('overview.snapshotFiles', {
                count: status.lastSuccess.files + 1,
                uploadedFiles: status.lastSuccess.uploadedFiles,
                uploadedBytes: formatBytes(status.lastSuccess.uploadedBytes),
                skipped:
                  status.lastSuccess.skippedFiles > 0
                    ? t('overview.filesSkipped', {
                        count: status.lastSuccess.skippedFiles,
                      })
                    : '',
              })}
            </Fact>
          </dl>
        )}
        {status.running && (
          <p role="status">
            {t('overview.running')}{' '}
            {status.running.total > 0 &&
              t('overview.progress', {
                percent: Math.floor(
                  (status.running.done / status.running.total) * 100,
                ).toLocaleString(formatLocale(), { useGrouping: false }),
              })}
          </p>
        )}
        {last?.status === 'failed' && last.errorKind && (
          <Alert>
            <AlertDescription>
              <p className="font-medium">
                {t('overview.lastAttemptFailed', {
                  date: formatDateTime(last.startedAt),
                })}
              </p>
              <p>{backupErrorText(last.errorKind, status.target)}</p>
            </AlertDescription>
          </Alert>
        )}
        {run.isError && <FormError message={errorMessage(run.error)} />}
        {check.busy && <p aria-hidden="true">{t('overview.checking')}</p>}
        {check.data &&
          (check.data.ok ? (
            <p role="status">{t('overview.checkSucceeded')}</p>
          ) : (
            <FormError
              message={backupErrorText(
                check.data.errorKind ?? 'failed',
                status.target,
              )}
            />
          ))}
        {check.isError && <FormError message={errorMessage(check.error)} />}
      </CardContent>
    </Card>
  )
}

type SftpDraft = Omit<
  NonNullable<BackupSettingsUpdate['sftp']>,
  'port' | 'password'
> & {
  port: string
  password: string
}
type SmbDraft = NonNullable<BackupSettingsUpdate['smb']> & { password: string }
type CertificateDraft = Omit<BackupRemoteUpdate, 'port' | 'password'> & {
  port: string
  password: string
}

const certificateWayOptions = {
  webdav: {
    labelKey: 'destination.webdav.label',
    hintKey: 'destination.webdav.hint',
    protocols: { tls: 'https', none: 'http' },
  },
  ftp: {
    labelKey: 'destination.ftp.label',
    hintKey: 'destination.ftp.hint',
    protocols: { tls: 'FTPS', none: 'FTP' },
  },
} as const

function defaultPort(way: BackupCertificateWay, encryption: BackupEncryption) {
  return way === 'webdav'
    ? backupDefaults.webdavPort[encryption]
    : backupDefaults.ftpPort
}

function initialCertificateDraft(
  way: BackupCertificateWay,
  saved: BackupRemoteStatus | null,
): CertificateDraft {
  const encryption = saved?.encryption ?? 'tls'
  return {
    host: saved?.host ?? '',
    port: String(saved?.port ?? defaultPort(way, encryption)),
    encryption,
    path: saved?.path ?? '',
    username: saved?.username ?? '',
    password: '',
    allowUnencrypted: saved?.allowUnencrypted ?? false,
  }
}

function sameHost(draft: string, saved?: string) {
  return draft.trim().toLowerCase() === saved?.trim().toLowerCase()
}

function sameEndpoint(
  draft: CertificateDraft,
  other: BackupRemoteStatus | CertificateDraft | null,
) {
  return (
    other !== null &&
    sameHost(draft.host, other.host) &&
    Number(draft.port) === Number(other.port) &&
    draft.encryption === other.encryption
  )
}

type WayDraft = {
  target: BackupTargetKind | null
  sftp: SftpDraft
  smb: SmbDraft
  webdav: CertificateDraft
  ftp: CertificateDraft
}

function wayDraft(status: BackupStatus): WayDraft {
  const { sftp, smb, target } = status
  return {
    target: target ?? (status.folderAvailable ? null : 'smb'),
    sftp: {
      host: sftp?.host ?? '',
      port: String(sftp?.port ?? backupDefaults.sftpPort),
      username: sftp?.username ?? '',
      path: sftp?.path ?? '',
      password: '',
    },
    smb: smb
      ? {
          host: smb.host,
          share: smb.share,
          path: smb.path,
          username: smb.username,
          password: '',
          allowUnencrypted: smb.allowUnencrypted,
        }
      : {
          host: '',
          share: '',
          path: '',
          username: '',
          password: '',
          allowUnencrypted: false,
        },
    webdav: initialCertificateDraft('webdav', status.webdav),
    ftp: initialCertificateDraft('ftp', status.ftp),
  }
}

function retentionDraft(status: BackupStatus) {
  return {
    keepDays: String(status.keepDays),
    keepWeeks: String(status.keepWeeks ?? backupDefaults.keepWeeks),
    keepMonths: String(status.keepMonths ?? backupDefaults.keepMonths),
    keepYears: String(status.keepYears ?? backupDefaults.keepYears),
    warnAfterDays: String(status.warnAfterDays),
  }
}

const backupSettingsScope = { id: 'backup-settings' }

async function storeBackupStatus(
  client: ReturnType<typeof useQueryClient>,
  data: BackupStatus,
) {
  await client.cancelQueries({ queryKey: backupKey, exact: true })
  client.setQueryData(backupKey, data)
}

function useBackupWaySave() {
  const client = useQueryClient()
  return useCredentialMutation(
    async (body: BackupSettingsUpdate) =>
      parseResponse(
        backupStatusSchema,
        await apiFetch(client, '/api/backup/settings', {
          method: 'PUT',
          body,
        }),
      ),
    {
      scope: backupSettingsScope,
      onSuccess: (data) => storeBackupStatus(client, data),
    },
  )
}

function useBackupSettingsPatch() {
  const client = useQueryClient()
  return useCredentialMutation(
    async (body: BackupSettingsPatch) =>
      parseResponse(
        backupStatusSchema,
        await apiFetch(client, '/api/backup/settings', {
          method: 'PATCH',
          body,
        }),
      ),
    {
      scope: backupSettingsScope,
      onSuccess: (data) => storeBackupStatus(client, data),
    },
  )
}

function keepLaterEdits<T extends object>(saved: T, submitted: T, current: T) {
  const next = { ...saved }
  for (const field of Object.keys(current) as (keyof T)[]) {
    if (current[field] !== submitted[field]) next[field] = current[field]
  }
  return next
}

function keepLaterWayEdits(
  saved: WayDraft,
  submitted: WayDraft,
  current: WayDraft,
): WayDraft {
  return {
    target: current.target === submitted.target ? saved.target : current.target,
    sftp: keepLaterEdits(saved.sftp, submitted.sftp, current.sftp),
    smb: keepLaterEdits(saved.smb, submitted.smb, current.smb),
    webdav: keepLaterEdits(saved.webdav, submitted.webdav, current.webdav),
    ftp: keepLaterEdits(saved.ftp, submitted.ftp, current.ftp),
  }
}

function useSettingsDraft<T extends object, Change>(
  status: BackupStatus,
  fromStatus: (status: BackupStatus) => T,
  successText: string,
  save: (change: Change) => Promise<BackupStatus>,
  merge = keepLaterEdits<T>,
) {
  const saved = fromStatus(status)
  const [draft, setDraft] = useState<T | null>(null)
  const [failure, setFailure] = useState('')
  const [busy, setBusy] = useState(false)
  const submitting = useRef(false)
  const { notify } = useSaveNotice()
  const value = draft ?? saved
  const dirty = JSON.stringify(value) !== JSON.stringify(saved)

  function edit(update: (value: T) => T) {
    setDraft((current) => update(current ?? saved))
    setFailure('')
  }

  function reset() {
    setDraft(null)
    setFailure('')
  }

  async function submit(
    event: SubmitEvent<HTMLFormElement>,
    prepare: (value: T, saved: T) => Change | string,
    onSuccess?: () => void,
  ) {
    event.preventDefault()
    if (!draft || !dirty || submitting.current) return
    const changes = prepare(draft, saved)
    if (typeof changes === 'string') {
      setFailure(changes)
      return
    }

    const anchor = event.nativeEvent.submitter
    submitting.current = true
    setBusy(true)
    setFailure('')
    try {
      const data = await save(changes)
      // Keep input typed after submitting, but clear any password just saved.
      setDraft((current) =>
        current && current !== draft
          ? merge(fromStatus(data), draft, current)
          : null,
      )
      onSuccess?.()
      notify('ok', successText, anchor)
    } catch (error) {
      const message = errorMessage(error)
      setFailure(message)
      notify(
        'error',
        i18n.t('storage:settings.saveFailed', { message }),
        anchor,
      )
    } finally {
      submitting.current = false
      setBusy(false)
    }
  }

  return { saved, value, dirty, busy, failure, edit, reset, submit }
}

function SettingsFooter({
  saveLabel,
  dirty,
  busy,
  failure,
  reset,
  saveBlocked,
}: {
  saveLabel: string
  dirty: boolean
  busy: boolean
  failure: string
  reset: () => void
  saveBlocked?: boolean
}) {
  const { t } = useTranslation(['storage', 'common'])
  return (
    <PartFooter>
      <FormError message={failure} />
      <div className="flex flex-wrap gap-2">
        <Button
          type="submit"
          disabled={!dirty || saveBlocked}
          busy={busy}
          busyLabel={t('common:saveNotice.saving')}
        >
          {saveLabel}
        </Button>
        <Button
          type="button"
          variant="outline"
          disabled={!dirty || busy}
          onClick={reset}
        >
          {t('settings.discard')}
        </Button>
      </div>
    </PartFooter>
  )
}

// Side by side, label, input and hint of each field share the rows of the
// surrounding grid, so inputs line up even when a label or hint wraps.
const fieldClass =
  'grid min-w-0 content-start gap-2 sm:row-span-3 sm:grid-rows-subgrid'
const fieldLabelClass = 'sm:self-end'

function TextField({
  label,
  hint,
  wide,
  ...props
}: {
  label: string
  hint?: string
  /** Spans both columns of a two-column grid. */
  wide?: boolean
} & React.ComponentProps<typeof Input>) {
  const id = useId()
  const hintId = useId()
  return (
    <div className={wide ? `${fieldClass} sm:col-span-2` : fieldClass}>
      <Label htmlFor={id} className={fieldLabelClass}>
        {label}
      </Label>
      <Input id={id} aria-describedby={hint ? hintId : undefined} {...props} />
      {hint && (
        <p id={hintId} className="text-sm text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  )
}

function TargetOption({
  label,
  hint,
  checked,
  disabled,
  onChange,
}: {
  label: string
  hint: string
  checked: boolean
  disabled?: boolean
  onChange: () => void
}) {
  const labelId = useId()
  const hintId = useId()
  return (
    <label className="flex items-start gap-3">
      <input
        type="radio"
        name="target"
        className="mt-1 size-4 shrink-0"
        aria-labelledby={labelId}
        aria-describedby={hintId}
        checked={checked}
        disabled={disabled}
        onChange={onChange}
      />
      <span className="grid min-w-0 gap-1">
        <span id={labelId}>{label}</span>
        <span
          id={hintId}
          className="text-sm text-muted-foreground wrap-anywhere"
        >
          {hint}
        </span>
      </span>
    </label>
  )
}

function UnencryptedTransfer({
  way,
  checked,
  onChange,
}: {
  way: 'smb' | BackupCertificateWay
  checked: boolean
  onChange: (checked: boolean) => void
}) {
  const { t } = useTranslation('storage')
  const warningId = useId()
  const passwordInClear = backupWayTraits[way].passwordInClearWhenUnencrypted
  return (
    <div className="grid gap-3">
      <Alert variant="destructive">
        <AlertDescription id={warningId}>
          {passwordInClear ? (
            <p>
              <Trans
                ns="storage"
                i18nKey="encryption.clearPasswordWarning"
                components={{ strong: <strong /> }}
              />
            </p>
          ) : (
            <>
              <p>{t('encryption.smbWarning')}</p>
              <p>{t('encryption.smbPasswordWarning')}</p>
              <p>{t('encryption.preferSmb3')}</p>
            </>
          )}
        </AlertDescription>
      </Alert>
      <label className="flex items-start gap-3 text-sm font-medium">
        <input
          type="checkbox"
          className="mt-0.5 size-4 shrink-0"
          aria-describedby={warningId}
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
        />
        {passwordInClear
          ? t('encryption.clearConsent')
          : t('encryption.smbConsent')}
      </label>
    </div>
  )
}

function EncryptionOptions({
  way,
  value,
  onChange,
}: {
  way: BackupCertificateWay
  value: BackupEncryption
  onChange: (encryption: BackupEncryption) => void
}) {
  const { t } = useTranslation('storage')
  const protocols = certificateWayOptions[way].protocols
  return (
    <fieldset className="grid min-w-0 gap-2 sm:col-span-2">
      <legend className="mb-1 font-medium">{t('encryption.title')}</legend>
      {backupEncryptions.map((encryption) => (
        <label key={encryption} className="flex items-start gap-3">
          <input
            type="radio"
            name="encryption"
            className="mt-1 size-4 shrink-0"
            checked={value === encryption}
            onChange={() => onChange(encryption)}
          />
          {encryption === 'tls'
            ? t('encryption.encrypted', { protocol: protocols[encryption] })
            : t('encryption.unencrypted', { protocol: protocols[encryption] })}
        </label>
      ))}
    </fieldset>
  )
}

function onOff(enabled: boolean) {
  return enabled
    ? i18n.t('storage:schedule.on')
    : i18n.t('storage:schedule.off')
}

function formatHour(hour: number) {
  return i18n.t('storage:schedule.hour', {
    hour: hour.toLocaleString(formatLocale(), {
      minimumIntegerDigits: 2,
      useGrouping: false,
    }),
  })
}

function BackupSchedule({ status }: { status: BackupStatus }) {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const enabledId = useId()
  const hourId = useId()
  const saveEnabled = useBackupSettingsPatch()
  const saveHour = useBackupSettingsPatch()
  const enabled = useInstantSave({
    reload: () => reloadSavedQuery(client, backupOptions(client)),
    saved: status.enabled,
    save: (next) => saveEnabled.submit({ enabled: next }),
    successText: (next) =>
      i18n.t('storage:schedule.savedEnabled', { state: onOff(next) }),
    keptText: (saved) =>
      i18n.t('storage:schedule.keptEnabled', { state: onOff(saved) }),
  })
  const hour = useInstantSave({
    reload: () => reloadSavedQuery(client, backupOptions(client)),
    saved: status.scheduleHour,
    save: (next) => saveHour.submit({ scheduleHour: next }),
    successText: (next) =>
      i18n.t('storage:schedule.savedHour', { time: formatHour(next) }),
    keptText: (saved) =>
      i18n.t('storage:schedule.keptHour', { time: formatHour(saved) }),
  })

  return (
    <SettingsPart title={t('schedule.title')} saveMode="instant">
      <SettingRow
        label={t('overview.daily')}
        labelId={enabledId}
        hint={t('schedule.dailyHint')}
      >
        <div className="grid justify-items-start gap-2">
          <div className="flex items-center gap-2">
            <button
              type="button"
              role="switch"
              aria-labelledby={enabledId}
              aria-checked={enabled.value}
              aria-disabled={enabled.blocked || undefined}
              aria-busy={enabled.pending || undefined}
              onClick={(event) =>
                void enabled.change(!enabled.value, event.currentTarget)
              }
              className="relative h-6 w-11 rounded-full bg-muted-foreground outline-none after:absolute after:top-1 after:left-1 after:size-4 after:rounded-full after:bg-white after:content-[''] dark:after:bg-background focus-visible:ring-3 focus-visible:ring-ring/50 dark:focus-visible:ring-ring aria-checked:bg-primary aria-checked:after:translate-x-5 aria-disabled:cursor-wait aria-disabled:opacity-70"
            />
            <span aria-hidden="true" className="font-medium">
              {onOff(enabled.value)}
            </span>
          </div>
          <InstantSaveNote {...enabled} />
        </div>
      </SettingRow>
      <SettingRow
        label={t('schedule.time')}
        htmlFor={hourId}
        hint={t('schedule.timeHint')}
      >
        <div className="grid justify-items-start gap-2">
          <NativeSelect
            id={hourId}
            className="w-auto max-w-full aria-disabled:cursor-wait aria-disabled:opacity-70"
            value={hour.value}
            aria-disabled={hour.blocked || undefined}
            aria-busy={hour.pending || undefined}
            onChange={(event) =>
              void hour.change(Number(event.target.value), event.currentTarget)
            }
          >
            {Array.from({ length: 24 }, (_, hour) => (
              <option key={hour} value={hour}>
                {formatHour(hour)}
              </option>
            ))}
          </NativeSelect>
          <InstantSaveNote {...hour} />
        </div>
      </SettingRow>
    </SettingsPart>
  )
}

type RetentionDraft = ReturnType<typeof retentionDraft>

type RetentionPatch = Pick<
  BackupSettingsPatch,
  'keepDays' | 'keepWeeks' | 'keepMonths' | 'keepYears' | 'warnAfterDays'
>

type RetentionField = keyof RetentionDraft

const retentionFields: {
  field: RetentionField
  labelKey: `retention.fields.${RetentionField}`
  bounds: { min: number; max: number }
}[] = [
  {
    field: 'keepDays',
    labelKey: 'retention.fields.keepDays',
    bounds: backupBounds.keepDays,
  },
  {
    field: 'keepWeeks',
    labelKey: 'retention.fields.keepWeeks',
    bounds: backupRetentionBounds.keepWeeks,
  },
  {
    field: 'keepMonths',
    labelKey: 'retention.fields.keepMonths',
    bounds: backupRetentionBounds.keepMonths,
  },
  {
    field: 'keepYears',
    labelKey: 'retention.fields.keepYears',
    bounds: backupRetentionBounds.keepYears,
  },
  {
    field: 'warnAfterDays',
    labelKey: 'retention.fields.warnAfterDays',
    bounds: backupBounds.warnAfterDays,
  },
]

function prepareRetention(
  value: RetentionDraft,
  saved: RetentionDraft,
): RetentionPatch | string {
  const patch: RetentionPatch = {}
  for (const { field, labelKey, bounds } of retentionFields) {
    const number = wholeNumber(value[field])
    if (!inBounds(number, bounds))
      return i18n.t('storage:retention.invalidNumber', {
        label: i18n.t(`storage:${labelKey}`),
        range: boundsText(bounds),
      })
    if (value[field] !== saved[field]) patch[field] = number
  }
  return patch
}

/** Digits only: an empty field is not 0. */
function wholeNumber(text: string) {
  return /^\s*\d+\s*$/u.test(text) ? Number(text) : Number.NaN
}

function inBounds(value: number, { min, max }: { min: number; max: number }) {
  return Number.isInteger(value) && value >= min && value <= max
}

function boundsText({ min, max }: { min: number; max: number }) {
  return i18n.t('storage:retention.range', { min, max })
}

function RetentionSettings({
  form,
}: {
  form: ReturnType<typeof useSettingsDraft<RetentionDraft, RetentionPatch>>
}) {
  const { t } = useTranslation('storage')
  /** The typed value while it could be saved, otherwise the saved one. */
  const shown = (field: RetentionField) => {
    const typed = wholeNumber(form.value[field])
    const { bounds } = retentionFields.find((entry) => entry.field === field)!
    return inBounds(typed, bounds) ? typed : Number(form.saved[field])
  }
  const days = shown('keepDays')
  const weeks = shown('keepWeeks')
  const months = shown('keepMonths')
  const years = shown('keepYears')
  const longerRetention = new Intl.ListFormat(formatLocale()).format(
    [
      weeks > 0 ? t('retention.weeks', { count: weeks }) : '',
      months > 0 ? t('retention.months', { count: months }) : '',
      years > 0 ? t('retention.years', { count: years }) : '',
    ].filter(Boolean),
  )
  const hints: Record<RetentionField, string> = {
    keepDays: t('retention.daysHint', {
      count: days,
      additional: longerRetention
        ? t('retention.additional', { periods: longerRetention })
        : '',
    }),
    keepWeeks: t('retention.hints.keepWeeks'),
    keepMonths: t('retention.hints.keepMonths'),
    keepYears: t('retention.hints.keepYears'),
    warnAfterDays: '',
  }
  return (
    <SettingsPart
      title={t('retention.title')}
      saveMode="button"
      dirty={form.dirty}
    >
      <form
        aria-label={t('retention.title')}
        onSubmit={(event) => void form.submit(event, prepareRetention)}
        noValidate
      >
        {retentionFields.map(({ field, labelKey, bounds }) => (
          <RetentionRow
            key={field}
            label={t(labelKey)}
            hint={
              hints[field]
                ? t('retention.rangeWithHint', {
                    range: boundsText(bounds),
                    hint: hints[field],
                  })
                : boundsText(bounds)
            }
            value={form.value[field]}
            changed={form.value[field] !== form.saved[field]}
            onChange={(text) =>
              form.edit((current) => ({ ...current, [field]: text }))
            }
          />
        ))}
        <SettingsFooter {...form} saveLabel={t('settings.save')} />
      </form>
    </SettingsPart>
  )
}

function RetentionRow({
  label,
  hint,
  value,
  changed,
  onChange,
}: {
  label: string
  hint: string
  value: string
  changed: boolean
  onChange: (text: string) => void
}) {
  const id = useId()
  const hintId = useId()
  return (
    <SettingRow
      label={label}
      htmlFor={id}
      changed={changed}
      hint={<span id={hintId}>{hint}</span>}
    >
      <Input
        id={id}
        className="w-24"
        aria-describedby={hintId}
        inputMode="numeric"
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </SettingRow>
  )
}

function WaySettings({
  status,
  check,
  draft,
  confirm,
}: {
  status: BackupStatus
  check: ReturnType<typeof useBackupCheck>
  draft: ReturnType<typeof useSettingsDraft<WayDraft, BackupSettingsUpdate>>
  confirm: ReturnType<typeof useCertificateConfirmation>
}) {
  const { t } = useTranslation('storage')
  const targetId = useId()
  const form = draft.value
  const setTarget = (target: BackupTargetKind) =>
    draft.edit((current) => ({ ...current, target }))
  const setRemote = <K extends 'sftp' | 'smb' | BackupCertificateWay>(
    way: K,
    patch: Partial<WayDraft[K]>,
  ) =>
    draft.edit((current) => {
      const next = {
        ...current,
        [way]: { ...current[way], ...patch },
      }
      if (isCertificateWay(way) && !sameEndpoint(next[way], current[way])) {
        next[way].allowUnencrypted =
          status[way]?.allowUnencrypted === true &&
          sameEndpoint(next[way], status[way])
      }
      return next
    })

  const { target } = form
  const remoteWay = target === 'ordner' ? null : target
  const remote = remoteWay ? form[remoteWay] : null
  const savedRemote = remoteWay ? status[remoteWay] : null
  const certificateWay = isCertificateWay(target) ? target : null
  const certificateDraft = certificateWay ? form[certificateWay] : null
  // Consent is given for the saved endpoint of the way that is in use.
  const canAllowUnencrypted =
    certificateWay !== null &&
    certificateDraft !== null &&
    status.target === certificateWay &&
    sameEndpoint(certificateDraft, status[certificateWay])
  const sameDevice =
    remote !== null &&
    sameHost(remote.host, savedRemote?.host) &&
    (target !== 'sftp' || Number(form.sftp.port) === status.sftp?.port)
  const keepsPassword = savedRemote?.passwordSet === true && sameDevice
  const showSmbUnencrypted =
    target === 'smb' &&
    sameDevice &&
    (status.smb?.allowUnencrypted ||
      (status.target === 'smb' &&
        (check.data?.errorKind === 'encryption-unavailable' ||
          status.notice?.kind === 'encryption-unavailable')))

  function changeEncryption(
    way: BackupCertificateWay,
    encryption: BackupEncryption,
  ) {
    const { port, encryption: previous } = form[way]
    setRemote(way, {
      encryption,
      port:
        Number(port) === defaultPort(way, previous)
          ? String(defaultPort(way, encryption))
          : port,
    })
  }

  function prepare(): BackupSettingsUpdate | string {
    if (target === 'sftp' && form.sftp.path.trim() === '')
      return t('destination.folderRequired')
    if (remote && remote.password === '' && !keepsPassword)
      return t('destination.passwordRequired')
    return {
      target,
      sftp:
        target === 'sftp'
          ? { ...form.sftp, port: Number(form.sftp.port) }
          : null,
      smb:
        target === 'smb'
          ? {
              ...form.smb,
              allowUnencrypted: Boolean(
                showSmbUnencrypted && form.smb.allowUnencrypted,
              ),
            }
          : null,
      ...(certificateWay &&
        certificateDraft && {
          [certificateWay]: {
            ...certificateDraft,
            port: Number(certificateDraft.port),
            allowUnencrypted:
              canAllowUnencrypted &&
              certificateDraft.encryption === 'none' &&
              certificateDraft.allowUnencrypted,
          },
        }),
    }
  }

  return (
    <SettingsPart
      title={t('destination.title')}
      saveMode="button"
      dirty={draft.dirty}
    >
      <form
        aria-label={t('destination.title')}
        onSubmit={(event) => {
          if (confirm.isPending) {
            event.preventDefault()
            return
          }
          void draft.submit(event, prepare, check.reset)
        }}
        noValidate
      >
        <SettingRow label={t('destination.target')} labelId={targetId}>
          <fieldset aria-labelledby={targetId} className="grid min-w-0 gap-2">
            <TargetOption
              label={t('destination.smb.label')}
              hint={t('destination.smb.hint')}
              checked={target === 'smb'}
              onChange={() => setTarget('smb')}
            />
            <TargetOption
              label={t('destination.sftp.label')}
              hint={t('destination.sftp.hint')}
              checked={target === 'sftp'}
              onChange={() => setTarget('sftp')}
            />
            <TargetOption
              label={t('destination.folder.label')}
              hint={
                status.folderAvailable
                  ? t('destination.folder.available')
                  : t('destination.folder.unavailable')
              }
              checked={target === 'ordner'}
              disabled={!status.folderAvailable}
              onChange={() => setTarget('ordner')}
            />
            {backupCertificateWays.map((way) => (
              <TargetOption
                key={way}
                label={t(certificateWayOptions[way].labelKey)}
                hint={t(certificateWayOptions[way].hintKey)}
                checked={target === way}
                onChange={() => setTarget(way)}
              />
            ))}
          </fieldset>
        </SettingRow>

        {remoteWay && remote && (
          <SettingRow label={t('destination.access')}>
            <div className="grid gap-3 sm:grid-cols-2">
              <TextField
                wide={certificateWay !== null}
                label={t('destination.host')}
                value={remote.host}
                onChange={(event) =>
                  setRemote(remoteWay, { host: event.target.value })
                }
                hint={t('destination.hostHint')}
                autoComplete="off"
              />
              {certificateWay && certificateDraft && (
                <EncryptionOptions
                  way={certificateWay}
                  value={certificateDraft.encryption}
                  onChange={(encryption) =>
                    changeEncryption(certificateWay, encryption)
                  }
                />
              )}
              {'port' in remote && (
                <TextField
                  label={t('destination.port')}
                  inputMode="numeric"
                  value={remote.port}
                  onChange={(event) =>
                    setRemote(remoteWay, { port: event.target.value })
                  }
                  hint={
                    remoteWay === 'webdav'
                      ? t('destination.webdav.portHint')
                      : undefined
                  }
                />
              )}
              {certificateWay && certificateDraft && (
                <TextField
                  label={t('destination.remoteFolder')}
                  value={certificateDraft.path}
                  onChange={(event) =>
                    setRemote(certificateWay, { path: event.target.value })
                  }
                  hint={t('destination.remoteFolderOptional')}
                />
              )}
              {remoteWay === 'smb' && (
                <>
                  <TextField
                    label={t('destination.smb.share')}
                    value={form.smb.share}
                    onChange={(event) =>
                      setRemote('smb', { share: event.target.value })
                    }
                    hint={t('destination.smb.shareHint')}
                  />
                  <TextField
                    wide
                    label={t('destination.smb.subfolder')}
                    value={form.smb.path}
                    onChange={(event) =>
                      setRemote('smb', { path: event.target.value })
                    }
                    hint={t('destination.smb.subfolderHint')}
                  />
                </>
              )}
              <TextField
                label={t('destination.username')}
                value={remote.username}
                onChange={(event) =>
                  setRemote(remoteWay, { username: event.target.value })
                }
                autoComplete="off"
              />
              <TextField
                label={t('destination.password')}
                type="password"
                value={remote.password}
                onChange={(event) =>
                  setRemote(remoteWay, { password: event.target.value })
                }
                autoComplete="new-password"
                placeholder={keepsPassword ? t('destination.passwordKept') : ''}
                hint={
                  savedRemote?.passwordSet && !sameDevice
                    ? remoteWay === 'sftp'
                      ? t('destination.sftp.passwordNewEndpoint')
                      : t('destination.passwordNewHost')
                    : t('destination.passwordHint')
                }
              />
              {remoteWay === 'sftp' && (
                <TextField
                  wide
                  label={t('destination.remoteFolder')}
                  value={form.sftp.path}
                  onChange={(event) =>
                    setRemote('sftp', { path: event.target.value })
                  }
                  hint={t('destination.sftp.folderHint')}
                />
              )}
            </div>
          </SettingRow>
        )}
        {showSmbUnencrypted && (
          <div className="py-3">
            <UnencryptedTransfer
              way="smb"
              checked={form.smb.allowUnencrypted}
              onChange={(allowUnencrypted) =>
                setRemote('smb', { allowUnencrypted })
              }
            />
          </div>
        )}
        {certificateWay &&
          certificateDraft?.encryption === 'none' &&
          (canAllowUnencrypted ? (
            <div className="py-3">
              <UnencryptedTransfer
                way={certificateWay}
                checked={certificateDraft.allowUnencrypted}
                onChange={(allowUnencrypted) =>
                  setRemote(certificateWay, { allowUnencrypted })
                }
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('encryption.consentAfterSave')}
            </p>
          ))}

        <SettingsFooter
          {...draft}
          saveLabel={t('destination.save')}
          saveBlocked={confirm.isPending}
        />
      </form>
    </SettingsPart>
  )
}

function Settings({
  status,
  check,
}: {
  status: BackupStatus
  check: ReturnType<typeof useBackupCheck>
}) {
  const { t } = useTranslation('storage')
  const retention = useSettingsDraft(
    status,
    retentionDraft,
    t('retention.saved'),
    useBackupSettingsPatch().submit,
  )
  const way = useSettingsDraft(
    status,
    wayDraft,
    t('destination.saved'),
    useBackupWaySave().submit,
    keepLaterWayEdits,
  )
  const confirm = useCertificateConfirmation()
  const target = way.value.target
  const saved = isCertificateWay(target) ? status[target] : null

  return (
    <>
      <Card>
        <CardHeader>
          <CardTitle>{t('settings.title')}</CardTitle>
        </CardHeader>
        <LeaveGuard dirty={retention.dirty || way.dirty} />
        <BackupSchedule status={status} />
        <RetentionSettings form={retention} />
        <WaySettings
          status={status}
          check={check}
          draft={way}
          confirm={confirm}
        />
      </Card>
      {isCertificateWay(target) &&
        saved?.encryption === 'tls' &&
        sameEndpoint(way.value[target], saved) && (
          <Certificate
            key={`${target}:${saved.host.toLowerCase()}:${saved.port}`}
            way={target}
            saved={saved}
            confirm={confirm}
            saving={way.busy}
            onConfirmed={check.reset}
          />
        )}
    </>
  )
}

function BackupNotes() {
  const { t } = useTranslation('storage')
  return (
    <Section title={t('notes.title')}>
      <ul className="grid list-disc gap-2 pl-5">
        <li>{t('notes.privateLetters')}</li>
        <li>{t('notes.unencryptedFiles')}</li>
      </ul>
    </Section>
  )
}

function HostKey({ status }: { status: BackupStatus }) {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const sftp = status.sftp
  const [fetched, setFetched] = useState<BackupHostKey | undefined>()
  const fetchKey = useMutation({
    networkMode: 'always',
    mutationFn: async () =>
      parseResponse(
        backupHostKeySchema,
        await sendWhenOnline(() =>
          apiFetch(client, '/api/backup/host-key/fetch', {
            method: 'POST',
          }),
        ),
      ),
    onSuccess: setFetched,
  })
  const confirm = useBackupChange(
    (fingerprint: string) =>
      apiFetch(client, '/api/backup/host-key/confirm', {
        method: 'POST',
        body: { fingerprint },
      }),
    ({ sftp: confirmed }) => {
      client.setQueryData<BackupStatus>(backupKey, (current) => {
        const saved = current?.sftp
        if (
          !saved ||
          !confirmed ||
          saved.host !== confirmed.host ||
          saved.port !== confirmed.port
        )
          return current
        return {
          ...current,
          sftp: {
            ...saved,
            hostKey: confirmed.hostKey,
            changedHostKey: confirmed.changedHostKey,
          },
        }
      })
    },
  )
  if (status.target !== 'sftp' || !sftp) return null
  return (
    <Section title={t('hostKey.title')}>
      <p>{t('hostKey.explanation')}</p>
      {sftp.hostKey ? (
        <dl className="grid gap-3">
          <Fact label={t('hostKey.confirmed')}>
            <code className="text-sm">
              {sftp.hostKey.algorithm} {sftp.hostKey.fingerprint}
            </code>
          </Fact>
          <Fact label={t('trust.confirmedAt')}>
            {formatDateTime(sftp.hostKey.confirmedAt)}
          </Fact>
        </dl>
      ) : (
        <p className="font-medium">{t('hostKey.none')}</p>
      )}
      {sftp.changedHostKey && (
        <Alert variant="destructive">
          <AlertDescription>
            <p className="font-medium">
              {t('hostKey.changed', {
                date: formatDateTime(sftp.changedHostKey.seenAt),
              })}
            </p>
            <code className="text-sm wrap-anywhere">
              {sftp.changedHostKey.algorithm} {sftp.changedHostKey.fingerprint}
            </code>
            <p>{t('hostKey.changedWarning')}</p>
          </AlertDescription>
        </Alert>
      )}
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        busy={fetchKey.isPending}
        busyLabel={t('hostKey.fetching')}
        onClick={() => fetchKey.mutate()}
      >
        {t('hostKey.fetch')}
      </Button>
      {fetchKey.isError && <FormError message={errorMessage(fetchKey.error)} />}
      {fetched && (
        <div className="grid gap-2">
          <p>{t('hostKey.presented')}</p>
          <code className="text-sm wrap-anywhere">
            {fetched.algorithm} {fetched.fingerprint}
          </code>
          <p className="text-sm text-muted-foreground">
            {t('hostKey.compare')}
          </p>
          <Button
            type="button"
            className="justify-self-start"
            busy={confirm.isPending}
            busyLabel={t('hostKey.confirming')}
            onClick={() =>
              void confirm.trigger(fetched.fingerprint, () =>
                setFetched(undefined),
              )
            }
          >
            {t('hostKey.confirm')}
          </Button>
          {confirm.isError && (
            <FormError message={errorMessage(confirm.error)} />
          )}
        </div>
      )}
    </Section>
  )
}

const certificateReasons = {
  'self-signed': 'certificate.reasons.selfSigned',
  expired: 'certificate.reasons.expired',
  'other-name': 'certificate.reasons.otherName',
  'unknown-issuer': 'certificate.reasons.unknownIssuer',
} as const satisfies Record<NonNullable<BackupCertificate['reason']>, string>

function Certificate({
  way,
  saved,
  confirm,
  saving,
  onConfirmed,
}: {
  way: BackupCertificateWay
  saved: BackupRemoteStatus
  confirm: ReturnType<typeof useCertificateConfirmation>
  saving: boolean
  onConfirmed: () => void
}) {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const fetchCertificate = useMutation({
    networkMode: 'always',
    mutationFn: async () =>
      parseResponse(
        backupCertificateSchema,
        await sendWhenOnline(() =>
          apiFetch(client, '/api/backup/certificate/fetch', {
            method: 'POST',
            body: { target: way },
          }),
        ),
      ),
  })
  const { certificate, changedCertificate } = saved
  const fetched = fetchCertificate.data
  return (
    <Section title={t('certificate.title')}>
      {certificate ? (
        <>
          <dl className="grid gap-3">
            <Fact label={t('certificate.confirmed')}>
              <code className="text-sm wrap-anywhere">
                {certificate.fingerprint}
              </code>
            </Fact>
            <Fact label={t('trust.confirmedAt')}>
              {formatDateTime(certificate.confirmedAt)}
            </Fact>
          </dl>
          <p>{t('certificate.exactMatch')}</p>
        </>
      ) : (
        <p>{t('certificate.explanation')}</p>
      )}
      {changedCertificate && (
        <Alert variant="destructive">
          <AlertDescription>
            <p className="font-medium">
              {t('certificate.changed', {
                date: formatDateTime(changedCertificate.seenAt),
              })}
            </p>
            <dl className="grid gap-2">
              {certificate && (
                <Fact label={t('certificate.previousFingerprint')}>
                  <code className="text-sm wrap-anywhere">
                    {certificate.fingerprint}
                  </code>
                </Fact>
              )}
              <Fact label={t('certificate.newFingerprint')}>
                <code className="text-sm wrap-anywhere">
                  {changedCertificate.fingerprint}
                </code>
              </Fact>
            </dl>
            <p>{t('certificate.changedWarning')}</p>
          </AlertDescription>
        </Alert>
      )}
      <Button
        type="button"
        variant="outline"
        className="justify-self-start"
        disabled={saving || confirm.isPending}
        busy={fetchCertificate.isPending}
        busyLabel={t('certificate.fetching')}
        onClick={() => {
          confirm.reset()
          fetchCertificate.mutate()
        }}
      >
        {t('certificate.fetch')}
      </Button>
      {fetchCertificate.isError && (
        <FormError message={errorMessage(fetchCertificate.error)} />
      )}
      {fetched && (
        <div className="grid gap-2">
          {fetched.trusted ? (
            <p>
              {changedCertificate
                ? t('certificate.acceptToResume')
                : certificate
                  ? t('certificate.acceptToUseNormalChecks')
                  : t('certificate.noConfirmation')}
            </p>
          ) : (
            <>
              <p>
                {fetched.reason
                  ? t(certificateReasons[fetched.reason])
                  : t('certificate.untrusted')}
              </p>
              <dl className="grid gap-2">
                <Fact label={t('certificate.validUntil')}>
                  {fetched.validTo
                    ? formatDateTime(fetched.validTo)
                    : t('space.unknown')}
                </Fact>
                <Fact label={t('certificate.fingerprint')}>
                  <code className="text-sm wrap-anywhere">
                    {fetched.fingerprint}
                  </code>
                </Fact>
              </dl>
              <p className="text-sm text-muted-foreground">
                {t('certificate.compare')}
              </p>
            </>
          )}
          {(!fetched.trusted || certificate || changedCertificate) && (
            <Button
              type="button"
              className="justify-self-start"
              disabled={saving || fetchCertificate.isPending}
              busy={confirm.isPending}
              busyLabel={t('certificate.confirming')}
              onClick={() =>
                void confirm.trigger(
                  { target: way, fingerprint: fetched.fingerprint },
                  () => {
                    fetchCertificate.reset()
                    onConfirmed()
                  },
                )
              }
            >
              {fetched.trusted
                ? t('certificate.accept')
                : t('certificate.confirm')}
            </Button>
          )}
          {confirm.isError && (
            <FormError message={errorMessage(confirm.error)} />
          )}
        </div>
      )}
    </Section>
  )
}

function Restore() {
  const { t } = useTranslation('storage')
  return (
    <Section title={t('restore.title')}>
      <p>{t('restore.instructions')}</p>
      <p>{t('restore.secrets')}</p>
      <ul className="grid list-disc gap-1 pl-5">
        <li>{t('restore.aiKey')}</li>
        <li>{t('restore.backup')}</li>
        <li>{t('restore.calendar')}</li>
        <li>{t('restore.signIn')}</li>
        <li>{t('restore.scanner')}</li>
      </ul>
      <p>{t('restore.accounts')}</p>
    </Section>
  )
}

export function StoragePage() {
  const { t } = useTranslation('storage')
  const client = useQueryClient()
  const storage = useQuery(storageOptions(client))
  const backup = useQuery(backupOptions(client))
  const check = useBackupCheck()
  return (
    <SettingsPageFrame
      title={t('page.title')}
      top={
        <>
          {backup.isError && <FormError message={errorMessage(backup.error)} />}
          {backup.data && (
            <BackupOverview
              status={backup.data}
              storage={storage.data}
              check={check}
            />
          )}
        </>
      }
      aside={
        <>
          {storage.isPending && <p role="status">{t('page.loading')}</p>}
          {storage.isError && (
            <FormError message={errorMessage(storage.error)} />
          )}
          {storage.data && <Storage status={storage.data} />}
          {backup.data && (
            <>
              <BackupNotes />
              <Restore />
            </>
          )}
        </>
      }
    >
      {backup.data && (
        <>
          <Settings status={backup.data} check={check} />
          <HostKey status={backup.data} />
        </>
      )}
    </SettingsPageFrame>
  )
}
