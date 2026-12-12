import {
  calendarStatusSchema,
  calendarTestResultSchema,
  maxCalendarReminderDays,
  taskKinds,
  type CalendarSettingsPatch,
  type CalendarSettingsUpdate,
  type CalendarStatus,
  type CalendarTest,
  type TaskKind,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useRef, useState, type ReactNode } from 'react'
import { Trans, useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { LeaveGuard } from '@/components/leave-guard'
import { useSaveNotice } from '@/components/save-notice'
import {
  DraftActions,
  InstantSaveNote,
  PartFooter,
  SettingRow,
  SettingsPageFrame,
  SettingsPart,
} from '@/components/settings-layout'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { NativeSelect } from '@/components/ui/native-select'
import {
  ApiError,
  apiFetch,
  errorMessage,
  parseResponse,
  useCredentialMutation,
} from '@/lib/api'
import { sendWhenOnline } from '@/lib/offline-write'
import { formatDateTime } from '@/lib/backup'
import {
  calendarErrorText,
  calendarKey,
  calendarOptions,
} from '@/lib/calendar-sync'
import { formatLocale } from '@/lib/i18n'
import { taskKindLabel } from '@/lib/tasks'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'

const reminderDays = Array.from(
  { length: maxCalendarReminderDays + 1 },
  (_, days) => days,
)

const scope = { id: 'calendar-settings' }

function formatNumber(value: number) {
  return value.toLocaleString(formatLocale(), { useGrouping: false })
}

function connectionFromStatus(status: CalendarStatus) {
  return {
    serverUrl: status.serverUrl,
    username: status.username,
    calendarUrl: status.calendarUrl,
    calendarName: status.calendarName,
  }
}

// The stored password is bound to server, user name and, when it lies
// on another host, the calendar (as on the server): only then it counts.
function matchesSavedConnection(values: Connection, saved: Connection) {
  if (values.username.trim() !== saved.username) return false
  const calendarPart = (server: string, calendar: string) => {
    if (calendar === '') return ''
    const origin = new URL(calendar).origin
    return origin === new URL(server).origin ? '' : origin
  }
  try {
    return (
      new URL(values.serverUrl).origin === new URL(saved.serverUrl).origin &&
      calendarPart(values.serverUrl, values.calendarUrl) ===
        calendarPart(saved.serverUrl, saved.calendarUrl)
    )
  } catch {
    return false
  }
}

type Connection = ReturnType<typeof connectionFromStatus>

async function storeStatus(
  client: ReturnType<typeof useQueryClient>,
  status: CalendarStatus,
) {
  await client.cancelQueries({ queryKey: calendarKey, exact: true })
  client.setQueryData(calendarKey, status)
}

function useCalendarSave() {
  const client = useQueryClient()
  return useCredentialMutation(
    (change: CalendarSettingsUpdate) => sendSettings(client, 'PUT', change),
    { scope, onSuccess: (next) => storeStatus(client, next) },
  )
}

async function sendSettings(
  client: ReturnType<typeof useQueryClient>,
  method: 'PUT' | 'PATCH',
  body: CalendarSettingsUpdate | CalendarSettingsPatch,
) {
  return parseResponse(
    calendarStatusSchema,
    await apiFetch(client, '/api/calendar/settings', {
      method,
      body,
      includeErrorBody: true,
    }),
  )
}

function useCalendarPatch() {
  const client = useQueryClient()
  return useCredentialMutation(
    (change: CalendarSettingsPatch) => sendSettings(client, 'PATCH', change),
    { scope, onSuccess: (next) => storeStatus(client, next) },
  )
}

function hasOldEntries(error: unknown) {
  if (!(error instanceof ApiError) || error.status !== 409) return false
  const body: unknown = error.cause
  return (
    typeof body === 'object' &&
    body !== null &&
    'reason' in body &&
    body.reason === 'old-entries'
  )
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

function Toggle({
  id,
  checked,
  onChange,
  pending,
  blocked,
  disabled,
}: {
  id: string
  checked: boolean
  onChange: (checked: boolean, anchor: HTMLElement) => void
  pending?: boolean
  blocked?: boolean
  disabled?: boolean
}) {
  return (
    <button
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-disabled={blocked || undefined}
      aria-busy={pending || undefined}
      disabled={disabled}
      onClick={(event) => {
        if (!blocked) onChange(!checked, event.currentTarget)
      }}
      className="relative h-6 w-11 rounded-full bg-muted-foreground outline-none after:absolute after:top-1 after:left-1 after:size-4 after:rounded-full after:bg-white after:content-[''] dark:after:bg-background focus-visible:ring-3 focus-visible:ring-ring/50 dark:focus-visible:ring-ring disabled:opacity-50 aria-checked:bg-primary aria-checked:after:translate-x-5 aria-disabled:cursor-wait aria-disabled:opacity-70"
    />
  )
}

const warningColor =
  'border-amber-300 bg-amber-50 dark:border-amber-700 dark:bg-amber-950/40'

function Warning({ children }: { children: ReactNode }) {
  return (
    <Alert className={warningColor}>
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

function ReminderField({
  label,
  field,
  saved,
  disabled,
}: {
  label: string
  field: 'reminderTerminDays' | 'reminderFristDays'
  saved: number
  disabled: boolean
}) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const id = useId()
  const save = useCalendarPatch()
  const reminder = useInstantSave({
    saved,
    save: (days) => save.submit({ [field]: days }),
    reload: () => reloadSavedQuery(client, calendarOptions(client)),
    successText: (days) =>
      t('reminders.saved', { label, days: formatNumber(days) }),
    keptText: (days) => t('reminders.kept', { days: formatNumber(days) }),
  })
  return (
    <SettingRow label={label} htmlFor={id}>
      <div className="grid justify-items-start gap-2">
        <NativeSelect
          id={id}
          value={reminder.value}
          disabled={disabled}
          aria-disabled={reminder.blocked || undefined}
          aria-busy={reminder.pending || undefined}
          onChange={(event) =>
            void reminder.change(
              Number(event.target.value),
              event.currentTarget,
            )
          }
        >
          {reminderDays.map((days) => (
            <option key={days} value={days}>
              {days === 0
                ? t('reminders.noReminder', { days: formatNumber(days) })
                : formatNumber(days)}
            </option>
          ))}
        </NativeSelect>
        <InstantSaveNote {...reminder} />
      </div>
    </SettingRow>
  )
}

function StatusLine({ status }: { status: CalendarStatus }) {
  const { t } = useTranslation('calendar')
  const failed = status.error || status.state === 'stopped'
  const inProgress = status.state === 'pending' || status.state === 'removing'
  const stateTexts: Record<CalendarStatus['state'], string> = {
    off: t('status.off'),
    ok:
      status.failedCount > 0
        ? t('status.otherTasksTransferred')
        : t('status.allTasksTransferred'),
    pending: t('status.pending', {
      count: status.pendingCount,
      formattedCount: formatNumber(status.pendingCount),
    }),
    stopped: t('status.stopped'),
    removing: t('status.removing'),
  }
  return (
    <>
      <Alert
        role="status"
        variant={failed ? 'destructive' : 'default'}
        className={!failed && inProgress ? warningColor : undefined}
      >
        <AlertDescription>
          {(status.state !== 'stopped' || !status.error) && (
            <p>
              {stateTexts[status.state]}
              {status.state === 'ok' && (
                <>
                  {status.lastSuccessAt ? (
                    <Trans
                      t={t}
                      i18nKey="status.lastTransfer"
                      components={{
                        time: <time dateTime={status.lastSuccessAt} />,
                      }}
                      values={{ date: formatDateTime(status.lastSuccessAt) }}
                    />
                  ) : (
                    t('status.neverTransferred')
                  )}
                </>
              )}
            </p>
          )}
          {status.error && (
            <p>
              {calendarErrorText(status.error)}
              {status.errorAt && (
                <>
                  {' '}
                  <time dateTime={status.errorAt}>
                    {formatDateTime(status.errorAt)}
                  </time>
                </>
              )}
            </p>
          )}
        </AlertDescription>
      </Alert>
      {status.failedCount > 0 && (
        <Warning>
          {t('status.rejectedEntries', {
            count: status.failedCount,
            formattedCount: formatNumber(status.failedCount),
          })}
        </Warning>
      )}
    </>
  )
}

function ConnectionPart({
  status,
  draft,
  setDraft,
  password,
  setPassword,
  dirty,
}: {
  status: CalendarStatus
  draft: Connection | null
  setDraft: (draft: Connection | null) => void
  password: string
  setPassword: (password: string) => void
  dirty: boolean
}) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const id = useId()
  const [oldEntries, setOldEntries] = useState(false)
  const settings = draft ?? connectionFromStatus(status)
  const removing = status.state === 'removing'
  const test = useCredentialMutation(async (body: CalendarTest) =>
    parseResponse(
      calendarTestResultSchema,
      await apiFetch(client, '/api/calendar/test', { method: 'POST', body }),
    ),
  )
  const save = useCalendarSave()
  const saveHome = useCalendarPatch()
  const home = useInstantSave({
    saved: status.allowHomeNetwork,
    save: (allowHomeNetwork) => saveHome.submit({ allowHomeNetwork }),
    reload: () => reloadSavedQuery(client, calendarOptions(client)),
    successText: (allowed) =>
      t(allowed ? 'homeNetwork.savedAllowed' : 'homeNetwork.savedDisallowed'),
    keptText: (allowed) =>
      t(allowed ? 'homeNetwork.keptAllowed' : 'homeNetwork.keptDisallowed'),
  })

  function changeSettings(changes: Partial<Connection>) {
    setDraft({ ...settings, ...changes })
  }

  function changeConnection(
    changes: Partial<Pick<Connection, 'serverUrl' | 'username'>>,
  ) {
    const matchesSaved = matchesSavedConnection(
      { ...settings, ...changes },
      status,
    )
    test.reset()
    changeSettings({
      ...changes,
      calendarUrl: matchesSaved ? status.calendarUrl : '',
      calendarName: matchesSaved ? status.calendarName : '',
    })
  }

  const credentials = password === '' ? {} : { password }
  async function testConnection(anchor: HTMLElement) {
    if (busy) return
    try {
      const result = await test.submit({
        serverUrl: settings.serverUrl,
        username: settings.username,
        ...credentials,
      })
      if (result.ok) {
        if (
          settings.calendarUrl &&
          !result.calendars.some(({ url }) => url === settings.calendarUrl)
        ) {
          changeSettings({ calendarUrl: '', calendarName: '' })
        }
        void client.invalidateQueries({ queryKey: calendarKey, exact: true })
      } else {
        notify('error', calendarErrorText(result.error), anchor)
      }
    } catch (error) {
      notify(
        'error',
        error instanceof ApiError && error.status === 429
          ? t('connection.tooManyTests')
          : errorMessage(error),
        anchor,
      )
    }
  }

  async function saveSettings(
    anchor: HTMLElement | null,
    leaveOldEntries = false,
  ) {
    if (busy || removing || !dirty) return
    if (settings.calendarUrl && password === '' && !passwordStored) {
      notify('error', t('connection.passwordRequired'), anchor)
      return
    }
    try {
      await save.submit({
        ...settings,
        ...credentials,
        ...(leaveOldEntries && { leaveOldEntries: true }),
      })
      setOldEntries(false)
      setDraft(null)
      setPassword('')
      test.reset()
      notify('ok', t('connection.saved'), anchor)
    } catch (error) {
      if (!leaveOldEntries && hasOldEntries(error)) setOldEntries(true)
      else {
        setOldEntries(false)
        notify(
          'error',
          t('connection.saveFailed', { error: errorMessage(error) }),
          anchor,
        )
      }
    }
  }

  const connectionBusy = test.isPending || save.isPending
  const busy = connectionBusy || home.pending
  const calendars = test.data?.ok
    ? test.data.calendars
    : settings.calendarUrl
      ? [{ url: settings.calendarUrl, name: settings.calendarName }]
      : []
  const passwordStored =
    status.hasPassword && matchesSavedConnection(settings, status)

  return (
    <>
      <SettingsPart
        title={t('connection.title')}
        saveMode="button"
        dirty={dirty}
      >
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void saveSettings(event.nativeEvent.submitter)
          }}
        >
          <fieldset disabled={busy || removing} className="min-w-0">
            <SettingRow
              label={t('connection.addressLabel')}
              htmlFor={`${id}-address`}
              hint={
                <p id={`${id}-address-help`}>{t('connection.addressHint')}</p>
              }
            >
              <Input
                required
                id={`${id}-address`}
                inputMode="url"
                autoCapitalize="none"
                maxLength={2000}
                aria-describedby={`${id}-address-help`}
                value={settings.serverUrl}
                onChange={(event) =>
                  changeConnection({ serverUrl: event.target.value })
                }
              />
            </SettingRow>
            <SettingRow
              label={t('connection.usernameLabel')}
              htmlFor={`${id}-username`}
            >
              <Input
                required
                id={`${id}-username`}
                autoCapitalize="none"
                autoComplete="off"
                maxLength={256}
                value={settings.username}
                onChange={(event) =>
                  changeConnection({ username: event.target.value })
                }
              />
            </SettingRow>
            <SettingRow
              label={t('connection.passwordLabel')}
              htmlFor={`${id}-password`}
              hint={
                <p id={`${id}-password-help`}>{t('connection.passwordHint')}</p>
              }
            >
              <Input
                id={`${id}-password`}
                type="password"
                autoComplete="new-password"
                maxLength={1024}
                value={password}
                placeholder={
                  passwordStored ? t('connection.passwordStored') : undefined
                }
                aria-describedby={`${id}-password-help`}
                onChange={(event) => setPassword(event.target.value)}
              />
            </SettingRow>
            {(test.data?.ok || settings.calendarUrl !== '') && (
              <SettingRow
                label={t('connection.calendarLabel')}
                htmlFor={`${id}-choice`}
              >
                <NativeSelect
                  id={`${id}-choice`}
                  value={settings.calendarUrl}
                  onChange={(event) => {
                    const selected = calendars.find(
                      ({ url }) => url === event.target.value,
                    )
                    if (selected)
                      changeSettings({
                        calendarUrl: selected.url,
                        calendarName: selected.name,
                      })
                  }}
                >
                  <option value="" disabled>
                    {t('connection.chooseCalendar')}
                  </option>
                  {calendars.map(({ url, name }) => (
                    <option key={url} value={url}>
                      {name}
                    </option>
                  ))}
                </NativeSelect>
              </SettingRow>
            )}
            <PartFooter>
              <Button
                type="button"
                variant="outline"
                className="w-fit"
                busy={test.isPending}
                busyLabel={t('connection.testing')}
                onClick={(event) => {
                  if (event.currentTarget.form?.reportValidity())
                    void testConnection(event.currentTarget)
                }}
              >
                {t('connection.test')}
              </Button>
              <DraftActions
                dirty={dirty}
                busy={save.isPending}
                saveLabel={t('connection.save')}
                discard={() => {
                  setDraft(null)
                  setPassword('')
                  test.reset()
                }}
              />
            </PartFooter>
          </fieldset>
        </form>
      </SettingsPart>
      <SettingsPart title={t('homeNetwork.title')} saveMode="instant">
        <SettingRow label={t('homeNetwork.allow')} htmlFor={`${id}-home`}>
          <div className="grid justify-items-start gap-2">
            <Toggle
              id={`${id}-home`}
              checked={home.value}
              pending={home.pending}
              blocked={home.blocked}
              disabled={removing || connectionBusy}
              onChange={(next, anchor) => void home.change(next, anchor)}
            />
            <InstantSaveNote {...home} />
            {home.value && <Warning>{t('homeNetwork.warning')}</Warning>}
          </div>
        </SettingRow>
      </SettingsPart>
      <Dialog
        open={oldEntries}
        onOpenChange={(open) => {
          if (!open && !save.isPending) setOldEntries(false)
        }}
      >
        <DialogContent closeDisabled={save.isPending}>
          <DialogTitle>{t('connection.oldEntries.title')}</DialogTitle>
          <DialogDescription>
            {t('connection.oldEntries.description')}
          </DialogDescription>
          <div className="flex flex-wrap gap-2">
            <DialogClose asChild>
              <Button type="button" variant="outline" disabled={save.isPending}>
                {t('actions.cancel')}
              </Button>
            </DialogClose>
            <Button
              type="button"
              busy={save.isPending}
              busyLabel={t('connection.saving')}
              disabled={removing}
              onClick={(event) => void saveSettings(event.currentTarget, true)}
            >
              {t('connection.oldEntries.keepAndSwitch')}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </>
  )
}

function CalendarOverview({ status }: { status: CalendarStatus }) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const syncAnchor = useRef<HTMLButtonElement>(null)
  const [confirmRemoval, setConfirmRemoval] = useState(false)
  const [removalCalendar, setRemovalCalendar] = useState<string | null>(null)
  const removing = status.state === 'removing'
  const currentRemoval = removing ? status.calendarUrl : null

  if (currentRemoval && currentRemoval !== removalCalendar) {
    setRemovalCalendar(currentRemoval)
  } else if (
    !removing &&
    removalCalendar !== null &&
    (status.enabled ||
      status.calendarUrl !== removalCalendar ||
      status.entryCount === 0)
  ) {
    setRemovalCalendar(null)
  }

  async function postAction(action: 'sync' | 'remove-all') {
    return parseResponse(
      calendarStatusSchema,
      await apiFetch(client, `/api/calendar/${action}`, { method: 'POST' }),
    )
  }

  const sync = useMutation<CalendarStatus, Error>({
    networkMode: 'always',
    mutationFn: () => sendWhenOnline(() => postAction('sync')),
    onSuccess: () => {
      // Settings may have been saved since the sync response was created.
      void client.invalidateQueries({ queryKey: calendarKey, exact: true })
    },
    onError: (error) =>
      notify('error', errorMessage(error), syncAnchor.current),
    onSettled: () => {
      syncAnchor.current = null
    },
  })
  const remove = useMutation<CalendarStatus, Error>({
    scope,
    networkMode: 'always',
    // Refuse offline clicks even if a calendar settings write holds the scope.
    onMutate: () => sendWhenOnline(() => Promise.resolve()),
    mutationFn: () => sendWhenOnline(() => postAction('remove-all')),
    onSuccess: async (next) => {
      await storeStatus(client, next)
      setRemovalCalendar(next.calendarUrl)
      setConfirmRemoval(false)
    },
    // The dialog stays open and hides everything behind it: the error is
    // shown inside the dialog.
  })
  const busy = sync.isPending || remove.isPending

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('overview.title')}</CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <StatusLine status={status} />
        <div className="flex flex-wrap gap-2">
          {status.enabled && (
            <Button
              type="button"
              variant="outline"
              disabled={busy || removing}
              busy={sync.isPending}
              busyLabel={t('overview.syncing')}
              onClick={(event) => {
                syncAnchor.current = event.currentTarget
                sync.mutate()
              }}
            >
              {t('overview.syncNow')}
            </Button>
          )}
          {status.calendarUrl && (
            <Dialog
              open={confirmRemoval}
              onOpenChange={(open) => {
                if (!remove.isPending) setConfirmRemoval(open)
              }}
            >
              <DialogTrigger asChild>
                <Button
                  type="button"
                  className="h-auto w-fit max-w-full text-wrap"
                  variant="outline"
                  disabled={busy || removing}
                  onClick={() => remove.reset()}
                >
                  {t('overview.removal.title')}
                </Button>
              </DialogTrigger>
              <DialogContent closeDisabled={remove.isPending}>
                <DialogTitle>{t('overview.removal.title')}</DialogTitle>
                <DialogDescription>
                  {t('overview.removal.description')}
                </DialogDescription>
                {remove.isError && (
                  <FormError message={errorMessage(remove.error)} />
                )}
                <div className="flex flex-wrap gap-2">
                  <DialogClose asChild>
                    <Button
                      type="button"
                      variant="outline"
                      disabled={remove.isPending}
                    >
                      {t('actions.cancel')}
                    </Button>
                  </DialogClose>
                  <Button
                    type="button"
                    variant="destructive"
                    busy={remove.isPending}
                    busyLabel={t('overview.removal.removing')}
                    onClick={() => remove.mutate()}
                  >
                    {t('overview.removal.confirm')}
                  </Button>
                </div>
              </DialogContent>
            </Dialog>
          )}
        </div>
        {removalCalendar === status.calendarUrl &&
          !removing &&
          status.entryCount > 0 && (
            <Warning>
              {t('overview.removal.remaining', {
                count: status.entryCount,
                formattedCount: formatNumber(status.entryCount),
              })}
            </Warning>
          )}
      </CardContent>
    </Card>
  )
}

function TransferPart({ status }: { status: CalendarStatus }) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const id = useId()
  const save = useCalendarPatch()
  const transfer = useInstantSave({
    reload: () => reloadSavedQuery(client, calendarOptions(client)),
    saved: status.enabled,
    save: (enabled) => save.submit({ enabled }),
    successText: (enabled) =>
      t(enabled ? 'transfer.savedOn' : 'transfer.savedOff'),
    keptText: (enabled) => t(enabled ? 'transfer.keptOn' : 'transfer.keptOff'),
  })
  const needsConnection =
    !status.enabled && (!status.configured || !status.hasPassword)

  return (
    <SettingsPart title={t('transfer.title')} saveMode="instant">
      <SettingRow
        label={t('transfer.enable')}
        htmlFor={id}
        hint={needsConnection && t('transfer.connectionRequired')}
      >
        <div className="grid justify-items-start gap-2">
          <Toggle
            id={id}
            checked={transfer.value}
            pending={transfer.pending}
            blocked={transfer.blocked}
            disabled={needsConnection || status.state === 'removing'}
            onChange={(next, anchor) => void transfer.change(next, anchor)}
          />
          <InstantSaveNote {...transfer} />
        </div>
      </SettingRow>
    </SettingsPart>
  )
}

function KindField({
  kind,
  saved,
  disabled,
}: {
  kind: TaskKind
  saved: boolean
  disabled: boolean
}) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const save = useCalendarPatch()
  const label = taskKindLabel(kind)
  const choice = useInstantSave({
    reload: () => reloadSavedQuery(client, calendarOptions(client)),
    saved,
    save: (checked) => save.submit({ kinds: { [kind]: checked } }),
    successText: (checked) =>
      t(checked ? 'taskKinds.savedSelected' : 'taskKinds.savedDeselected', {
        label,
      }),
    keptText: (checked) =>
      t(checked ? 'taskKinds.keptSelected' : 'taskKinds.keptDeselected', {
        label,
      }),
  })
  return (
    <div className="grid justify-items-start gap-1">
      <Label className="gap-2">
        <input
          type="checkbox"
          className="size-4 accent-primary"
          checked={choice.value}
          disabled={disabled}
          aria-disabled={choice.blocked || undefined}
          aria-busy={choice.pending || undefined}
          onChange={(event) =>
            void choice.change(event.target.checked, event.currentTarget)
          }
        />
        {label}
      </Label>
      <InstantSaveNote {...choice} />
    </div>
  )
}

function TaskKindsPart({
  status,
  disabled,
}: {
  status: CalendarStatus
  disabled: boolean
}) {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const id = useId()
  const save = useCalendarPatch()
  const privateTasks = useInstantSave({
    reload: () => reloadSavedQuery(client, calendarOptions(client)),
    saved: status.includePrivate,
    save: (includePrivate) => save.submit({ includePrivate }),
    successText: (value) =>
      t(value ? 'taskKinds.private.savedOn' : 'taskKinds.private.savedOff'),
    keptText: (value) =>
      t(value ? 'taskKinds.private.keptOn' : 'taskKinds.private.keptOff'),
  })
  return (
    <SettingsPart title={t('taskKinds.title')} saveMode="instant">
      <SettingRow label={t('taskKinds.label')} labelId={`${id}-kinds`}>
        <div
          role="group"
          aria-labelledby={`${id}-kinds`}
          className="grid gap-3 sm:grid-cols-2"
        >
          {taskKinds.map((kind) => (
            <KindField
              key={kind}
              kind={kind}
              saved={status.kinds.includes(kind)}
              disabled={disabled}
            />
          ))}
        </div>
      </SettingRow>
      <SettingRow label={t('taskKinds.private.include')} htmlFor={id}>
        <div className="grid justify-items-start gap-2">
          <input
            id={id}
            type="checkbox"
            className="size-4 accent-primary"
            checked={privateTasks.value}
            disabled={disabled}
            aria-disabled={privateTasks.blocked || undefined}
            aria-busy={privateTasks.pending || undefined}
            aria-describedby={privateTasks.value ? `${id}-warning` : undefined}
            onChange={(event) =>
              void privateTasks.change(
                event.target.checked,
                event.currentTarget,
              )
            }
          />
          {privateTasks.value && (
            <div id={`${id}-warning`}>
              <Warning>{t('taskKinds.private.warning')}</Warning>
            </div>
          )}
          <InstantSaveNote {...privateTasks} />
        </div>
      </SettingRow>
    </SettingsPart>
  )
}

function RemindersPart({
  status,
  disabled,
}: {
  status: CalendarStatus
  disabled: boolean
}) {
  const { t } = useTranslation('calendar')
  return (
    <SettingsPart title={t('reminders.title')} saveMode="instant">
      <ReminderField
        label={t('reminders.appointments')}
        field="reminderTerminDays"
        saved={status.reminderTerminDays}
        disabled={disabled}
      />
      <ReminderField
        label={t('reminders.deadlinesAndSubmissions')}
        field="reminderFristDays"
        saved={status.reminderFristDays}
        disabled={disabled}
      />
    </SettingsPart>
  )
}

function CalendarSettings({ status }: { status: CalendarStatus }) {
  const { t } = useTranslation('calendar')
  const [connection, setConnection] = useState<Connection | null>(null)
  const [password, setPassword] = useState('')
  const savedConnection = connectionFromStatus(status)
  const connectionDirty =
    password !== '' ||
    (connection !== null &&
      (Object.keys(connection) as (keyof Connection)[]).some(
        (key) => connection[key] !== savedConnection[key],
      ))
  const missingConnection = !status.serverUrl.trim() || !status.username.trim()
  const disabled = missingConnection || status.state === 'removing'
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('setup.title')}</CardTitle>
      </CardHeader>
      <LeaveGuard dirty={connectionDirty} />
      <TransferPart status={status} />
      <ConnectionPart
        status={status}
        draft={connection}
        setDraft={setConnection}
        password={password}
        setPassword={setPassword}
        dirty={connectionDirty}
      />
      {missingConnection && (
        <CardContent>
          <p>{t('setup.connectionRequired')}</p>
        </CardContent>
      )}
      <TaskKindsPart status={status} disabled={disabled} />
      <RemindersPart status={status} disabled={disabled} />
    </Card>
  )
}

export function CalendarPage() {
  const { t } = useTranslation('calendar')
  const client = useQueryClient()
  const calendar = useQuery({
    ...calendarOptions(client),
    refetchInterval: (query) =>
      query.state.data?.state === 'removing'
        ? 2000
        : // Waiting entries go out in the background: show when they did.
          query.state.data?.state === 'pending'
          ? 5000
          : false,
  })

  return (
    <SettingsPageFrame
      title={t('page.title')}
      top={calendar.data && <CalendarOverview status={calendar.data} />}
      aside={
        <Section title={t('page.noticeTitle')}>
          <p>{t('page.notice')}</p>
        </Section>
      }
    >
      {calendar.isPending && <p role="status">{t('page.loading')}</p>}
      {calendar.isError && <FormError message={errorMessage(calendar.error)} />}
      {calendar.data && <CalendarSettings status={calendar.data} />}
    </SettingsPageFrame>
  )
}
