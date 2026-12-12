import {
  scannerAccountCreateSchema,
  scannerPasswordSchema,
  scannerSettingsSchema,
  type ScannerAccount,
  type ScannerHandshake,
  type ScannerSettings,
} from '@postfuchs/shared'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useId, useState, type ReactNode, type SubmitEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { FormError } from '@/components/auth-form'
import { ExternalLink } from '@/components/external-link'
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
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import {
  apiFetch,
  errorMessage,
  parseResponse,
  useCredentialMutation,
} from '@/lib/api'
import { formatTime } from '@/lib/ingestion'
import { inputIssueText } from '@/lib/input-issues'
import { reloadSavedQuery, useInstantSave } from '@/lib/instant-save'
import {
  attemptResultText,
  generatePassword,
  needsLegacy,
  refusedText,
  scannerKey,
  scannerOptions,
  stageText,
} from '@/lib/scanner'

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

const scope = { id: 'scanner-settings' }

/** Saves a change; every scanner route answers with the whole settings. */
function useScannerChange<T>(request: (body: T) => Promise<unknown>) {
  const client = useQueryClient()
  return useCredentialMutation(
    async (body: T) =>
      parseResponse(scannerSettingsSchema, await request(body)),
    {
      scope,
      onSuccess: async (data: ScannerSettings) => {
        await client.cancelQueries({ queryKey: scannerKey, exact: true })
        client.setQueryData(scannerKey, data)
      },
    },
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

function Connection({ settings }: { settings: ScannerSettings }) {
  const { t } = useTranslation('scanner')
  const address = window.location.hostname
  return (
    <Section title={t('connection.title')}>
      {!settings.running && (
        <Alert variant="destructive">
          <AlertDescription>
            {t('connection.receiverStopped', {
              disableSetting: 'POSTFUCHS_SFTP_PORT=aus',
            })}
          </AlertDescription>
        </Alert>
      )}
      <dl className="grid gap-3 sm:grid-cols-2">
        <Fact label={t('connection.host')}>{address}</Fact>
        <Fact label={t('connection.port')}>{settings.port ?? '–'}</Fact>
        <Fact label={t('connection.method')}>
          {t('connection.passwordMethod', { protocol: 'SFTP' })}
        </Fact>
        <Fact label={t('connection.folders')}>
          {settings.folders.includes('altbestand')
            ? t('connection.allFolders', {
                post: 'post',
                private: 'privat',
                oldLetters: 'altbestand',
              })
            : t('connection.standardFolders', {
                post: 'post',
                private: 'privat',
              })}
        </Fact>
      </dl>
      <p className="text-sm text-muted-foreground">
        {t('connection.addressHint', {
          envFile: '.env',
          publishSetting: 'POSTFUCHS_SFTP_PUBLISH',
        })}
      </p>
    </Section>
  )
}

function HostKeys({ settings }: { settings: ScannerSettings }) {
  const { t } = useTranslation('scanner')
  return (
    <Section title={t('hostKeys.title')}>
      <p className="text-sm">
        {t('hostKeys.instructions', { ed25519: 'Ed25519', rsa: 'RSA' })}
      </p>
      <ul className="grid gap-3">
        {settings.hostKeys.map((key) => (
          <li key={key.algorithm} className="grid gap-1">
            <span className="text-sm text-muted-foreground">
              {t('hostKeys.fingerprint', {
                algorithm: key.algorithm === 'rsa' ? 'RSA' : 'Ed25519',
              })}
            </span>
            <code className="text-sm wrap-anywhere">{key.fingerprint}</code>
            <Button
              asChild
              variant="outline"
              size="sm"
              className="justify-self-start"
            >
              <a
                href={`/api/scanner/keys/${key.algorithm}`}
                download={`postfuchs-${key.algorithm}.pub`}
              >
                {t('hostKeys.download', {
                  algorithm: key.algorithm === 'rsa' ? 'RSA' : 'Ed25519',
                })}
              </a>
            </Button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

function PasswordInput({
  value,
  onChange,
  label,
}: {
  value: string
  onChange: (value: string) => void
  label: string
}) {
  const { t } = useTranslation('scanner')
  const id = useId()
  return (
    <>
      <SettingRow
        label={label}
        htmlFor={id}
        hint={<p id={`${id}-hint`}>{t('password.hint')}</p>}
      >
        {/* Shown in plain text: it has to be typed in at the scanner. */}
        <Input
          id={id}
          aria-describedby={`${id}-hint`}
          className="font-mono"
          value={value}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onChange(event.target.value)}
        />
      </SettingRow>
      <PartFooter>
        <Button
          className="w-fit"
          type="button"
          variant="outline"
          onClick={() => onChange(generatePassword())}
        >
          {t('password.generate')}
        </Button>
      </PartFooter>
    </>
  )
}

function AddAccount({
  username,
  password,
  setUsername,
  setPassword,
}: {
  username: string
  password: string
  setUsername: (value: string) => void
  setPassword: (value: string) => void
}) {
  const { t } = useTranslation('scanner')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  const usernameId = useId()
  const dirty = username !== '' || password !== ''
  const add = useScannerChange((body: { username: string; password: string }) =>
    apiFetch(client, '/api/scanner/accounts', { method: 'POST', body }),
  )

  function discard() {
    setUsername('')
    setPassword('')
    setError(null)
  }

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (add.isPending) return
    const anchor = event.nativeEvent.submitter
    setError(null)
    const parsed = scannerAccountCreateSchema.safeParse({ username, password })
    if (!parsed.success) {
      setError(inputIssueText(parsed.error.issues[0], t('messages.checkInput')))
      return
    }
    try {
      await add.submit(parsed.data)
      discard()
      notify(
        'ok',
        t('addAccount.saved', { username: parsed.data.username }),
        anchor,
      )
    } catch (error) {
      notify(
        'error',
        t('messages.saveError', { error: errorMessage(error) }),
        anchor,
      )
    }
  }

  return (
    <SettingsPart title={t('addAccount.title')} saveMode="button" dirty={dirty}>
      <form onSubmit={handleSubmit} noValidate>
        <fieldset disabled={add.isPending} className="min-w-0">
          <SettingRow label={t('addAccount.username')} htmlFor={usernameId}>
            <Input
              id={usernameId}
              value={username}
              autoComplete="off"
              onChange={(event) => setUsername(event.target.value)}
            />
          </SettingRow>
          <PasswordInput
            label={t('password.label')}
            value={password}
            onChange={setPassword}
          />
          <PartFooter>
            <FormError message={error} />
            <DraftActions
              dirty={dirty}
              busy={add.isPending}
              disabled={false}
              saveLabel={t('addAccount.save')}
              busyLabel={t('addAccount.saving')}
              discard={discard}
            />
          </PartFooter>
        </fieldset>
      </form>
    </SettingsPart>
  )
}

function ChangePassword({
  account,
  onDone,
  setDirty,
}: {
  account: ScannerAccount
  onDone: () => void
  setDirty: (dirty: boolean) => void
}) {
  const { t } = useTranslation('scanner')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [password, setPassword] = useState('')
  const [error, setError] = useState<string | null>(null)
  const change = useScannerChange((body: { password: string }) =>
    apiFetch(client, `/api/scanner/accounts/${account.id}/password`, {
      method: 'PUT',
      body,
    }),
  )

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (change.isPending) return
    const anchor = event.nativeEvent.submitter
    setError(null)
    const parsed = scannerPasswordSchema.safeParse(password)
    if (!parsed.success) {
      setError(inputIssueText(parsed.error.issues[0], t('messages.checkInput')))
      return
    }
    try {
      await change.submit({ password: parsed.data })
      notify('ok', t('password.saved', { username: account.username }), anchor)
      onDone()
    } catch (error) {
      notify(
        'error',
        t('messages.saveError', { error: errorMessage(error) }),
        anchor,
      )
    }
  }

  return (
    <SettingsPart
      title={t('password.changeFor', { username: account.username })}
      saveMode="button"
      dirty={password !== ''}
    >
      <form onSubmit={handleSubmit} noValidate>
        <fieldset disabled={change.isPending} className="min-w-0">
          <PasswordInput
            label={t('password.newFor', { username: account.username })}
            value={password}
            onChange={(value) => {
              setPassword(value)
              setDirty(value !== '')
            }}
          />
          <PartFooter>
            <FormError message={error} />
            <DraftActions
              dirty={password !== ''}
              busy={change.isPending}
              disabled={false}
              saveLabel={t('password.save')}
              discard={() => {
                setPassword('')
                setDirty(false)
                setError(null)
              }}
            />
            <Button
              className="w-fit"
              type="button"
              size="sm"
              variant="outline"
              onClick={onDone}
            >
              {t('actions.cancel')}
            </Button>
          </PartFooter>
        </fieldset>
      </form>
    </SettingsPart>
  )
}

function AccountItem({
  account,
  setDirty,
}: {
  account: ScannerAccount
  setDirty: (dirty: boolean) => void
}) {
  const { t } = useTranslation('scanner')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [mode, setMode] = useState<'view' | 'password' | 'delete'>('view')
  const toggle = useScannerChange((disabled: boolean) =>
    apiFetch(client, `/api/scanner/accounts/${account.id}`, {
      method: 'PUT',
      body: { disabled },
    }),
  )
  const remove = useScannerChange(() =>
    apiFetch(client, `/api/scanner/accounts/${account.id}`, {
      method: 'DELETE',
    }),
  )
  async function changeAccount(
    action: 'toggle' | 'remove',
    anchor: HTMLElement,
  ) {
    try {
      if (action === 'toggle') {
        await toggle.submit(!account.disabled)
        notify(
          'ok',
          t(account.disabled ? 'account.unlocked' : 'account.locked', {
            username: account.username,
          }),
          anchor,
        )
      } else {
        await remove.submit(null)
        notify(
          'ok',
          t('account.deleted', { username: account.username }),
          anchor,
        )
      }
    } catch (error) {
      notify(
        'error',
        t('messages.saveError', { error: errorMessage(error) }),
        anchor,
      )
    }
  }

  return (
    <li>
      <div className="grid gap-2 px-5 pt-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 font-medium wrap-anywhere">
            {account.username}
          </span>
          {account.disabled && (
            <Badge variant="secondary">{t('account.lockedBadge')}</Badge>
          )}
        </div>
        <dl className="grid gap-2 text-sm">
          <Fact label={t('account.lastAttempt')}>
            {account.lastAttempt
              ? t('account.attemptDetails', {
                  time: formatTime(account.lastAttempt.at),
                  result: attemptResultText(account.lastAttempt.result),
                })
              : t('account.noAttempt')}
          </Fact>
          {account.lastAttempt && account.lastAttempt.refused.length > 0 && (
            <Fact label={t('account.refused')}>
              <ul className="grid gap-0.5 font-normal">
                {account.lastAttempt.refused.map((refused) => (
                  <li key={`${refused.operation}-${refused.folder}`}>
                    {refusedText(refused)}
                  </li>
                ))}
              </ul>
            </Fact>
          )}
          <Fact label={t('account.lastFile')}>
            {account.lastFile
              ? t('account.fileDetails', {
                  time: formatTime(account.lastFile.at),
                  fileName: account.lastFile.fileName,
                  folder: account.lastFile.folder,
                })
              : t('account.noFile')}
          </Fact>
        </dl>
      </div>
      {mode === 'password' && (
        <ChangePassword
          account={account}
          setDirty={setDirty}
          onDone={() => {
            setDirty(false)
            setMode('view')
          }}
        />
      )}
      <div className="px-5">
        <PartFooter>
          {mode === 'delete' && (
            <div className="grid gap-2">
              <p className="text-sm">
                {t('account.confirmDelete', { username: account.username })}
              </p>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="destructive"
                  busy={remove.isPending}
                  busyLabel={t('account.deleting')}
                  onClick={(event) =>
                    void changeAccount('remove', event.currentTarget)
                  }
                >
                  {t('account.deleteConfirmed')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={remove.isPending}
                  onClick={() => setMode('view')}
                >
                  {t('actions.cancel')}
                </Button>
              </div>
            </div>
          )}
          {mode === 'view' && (
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="outline"
                disabled={toggle.isPending}
                onClick={() => setMode('password')}
              >
                {t('password.change')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                busy={toggle.isPending}
                busyLabel={
                  account.disabled
                    ? t('account.unlocking')
                    : t('account.locking')
                }
                onClick={(event) =>
                  void changeAccount('toggle', event.currentTarget)
                }
              >
                {account.disabled ? t('account.unlock') : t('account.lock')}
              </Button>
              <Button
                size="sm"
                variant="outline"
                disabled={toggle.isPending}
                onClick={() => setMode('delete')}
              >
                {t('actions.delete')}
              </Button>
            </div>
          )}
        </PartFooter>
      </div>
    </li>
  )
}

function Accounts({ settings }: { settings: ScannerSettings }) {
  const { t } = useTranslation('scanner')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [dirtyPasswords, setDirtyPasswords] = useState<Record<number, boolean>>(
    {},
  )
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('accounts.title')}</CardTitle>
      </CardHeader>
      <LeaveGuard
        dirty={Boolean(
          username ||
          password ||
          settings.accounts.some(({ id }) => dirtyPasswords[id]),
        )}
      />
      {settings.accounts.length === 0 ? (
        <CardContent>
          <p>{t('accounts.empty')}</p>
        </CardContent>
      ) : (
        <ul className="divide-y divide-border">
          {settings.accounts.map((account) => (
            <AccountItem
              key={account.id}
              account={account}
              setDirty={(dirty) =>
                setDirtyPasswords((current) => ({
                  ...current,
                  [account.id]: dirty,
                }))
              }
            />
          ))}
        </ul>
      )}
      <AddAccount
        username={username}
        password={password}
        setUsername={setUsername}
        setPassword={setPassword}
      />
    </Card>
  )
}

function HandshakeFacts({ handshake }: { handshake: ScannerHandshake }) {
  const { t } = useTranslation('scanner')
  return (
    <dl className="grid gap-2 text-sm">
      <Fact label={t('handshake.time')}>{formatTime(handshake.at)}</Fact>
      <Fact label={t('handshake.device')}>
        {handshake.client ?? t('handshake.unknown')}
      </Fact>
      <Fact label={t('handshake.result')}>
        {handshake.failedStage
          ? t('handshake.failed', { stage: stageText(handshake.failedStage) })
          : handshake.legacy
            ? t('handshake.connectedLegacy')
            : t('handshake.connected')}
      </Fact>
      {handshake.agreed && (
        <Fact label={t('handshake.agreed')}>
          <code className="font-normal">
            {handshake.agreed.kex}, {handshake.agreed.hostKey}
          </code>
        </Fact>
      )}
      <Fact label={t('handshake.offeredKeyExchange')}>
        <code className="font-normal">
          {handshake.offered.kex.join(', ') || '–'}
        </code>
      </Fact>
      <Fact label={t('handshake.offeredServerKeys')}>
        <code className="font-normal">
          {handshake.offered.hostKey.join(', ') || '–'}
        </code>
      </Fact>
    </dl>
  )
}

function Methods({ settings }: { settings: ScannerSettings }) {
  const { t } = useTranslation('scanner')
  const client = useQueryClient()
  const id = useId()
  const save = useScannerChange((legacyAlgorithms: boolean) =>
    apiFetch(client, '/api/scanner', {
      method: 'PUT',
      body: { legacyAlgorithms },
    }),
  )
  const legacy = useInstantSave({
    reload: () => reloadSavedQuery(client, scannerOptions(client)),
    saved: settings.legacyAlgorithms,
    save: save.submit,
    successText: (allowed) =>
      t(allowed ? 'methods.savedAllowed' : 'methods.savedDisallowed'),
    keptText: (allowed) =>
      t(allowed ? 'methods.keptAllowed' : 'methods.keptDisallowed'),
  })
  return (
    <Card>
      <CardHeader>
        <CardTitle>{t('methods.title')}</CardTitle>
      </CardHeader>
      <SettingsPart title={t('methods.olderScanners')} saveMode="instant">
        <SettingRow
          label={t('methods.allowOlder')}
          htmlFor={id}
          hint={<p id={`${id}-hint`}>{t('methods.hint')}</p>}
        >
          <div className="grid justify-items-start gap-2">
            <input
              id={id}
              type="checkbox"
              className="size-4 accent-primary"
              checked={legacy.value}
              aria-disabled={legacy.blocked || undefined}
              aria-busy={legacy.pending || undefined}
              aria-describedby={`${id}-hint`}
              onChange={(event) =>
                void legacy.change(event.target.checked, event.currentTarget)
              }
            />
            <InstantSaveNote {...legacy} />
            {legacy.value && !settings.legacyAvailable && (
              <Alert variant="destructive">
                <AlertDescription>
                  {t('methods.unavailable', { algorithm: 'ssh-rsa' })}
                </AlertDescription>
              </Alert>
            )}
            {settings.lastHandshake &&
              needsLegacy(settings.lastHandshake) &&
              !legacy.value && (
                <Alert>
                  <AlertDescription>
                    {t('methods.tryOlder', {
                      allowOlder: t('methods.allowOlder'),
                    })}
                  </AlertDescription>
                </Alert>
              )}
          </div>
        </SettingRow>
      </SettingsPart>
    </Card>
  )
}

function LastConnection({ handshake }: { handshake: ScannerHandshake | null }) {
  const { t } = useTranslation('scanner')
  return (
    <Section title={t('handshake.title')}>
      {handshake ? (
        <HandshakeFacts handshake={handshake} />
      ) : (
        <p className="text-sm">{t('handshake.noneSinceRestart')}</p>
      )}
    </Section>
  )
}

function Guide({ settings }: { settings: ScannerSettings }) {
  const { t } = useTranslation('scanner')
  return (
    <Section title={t('guide.title')}>
      <ol className="grid list-decimal gap-2 pl-5">
        <li>{t('guide.createAccount')}</li>
        <li>{t('guide.importKey', { ed25519: 'Ed25519', rsa: 'RSA' })}</li>
        <li>
          {t('guide.destination', {
            protocol: 'SFTP',
            envFile: '.env',
            publishSetting: 'POSTFUCHS_SFTP_PUBLISH',
            defaultPort: 22,
            folders: settings.folders.includes('altbestand')
              ? t('guide.allFolders', {
                  post: 'post',
                  private: 'privat',
                  oldLetters: 'altbestand',
                })
              : t('guide.standardFolders', { post: 'post', private: 'privat' }),
          })}
        </li>
        <li>{t('guide.fileType')}</li>
        <li>
          {t('guide.testScan', {
            lastConnection: t('handshake.title'),
            allowOlder: t('methods.allowOlder'),
          })}
        </li>
      </ol>
      <p className="text-sm">
        <ExternalLink href="https://github.com/FrankMudhenn/postfuchs/blob/main/docs/scanner-einrichten.md">
          {t('guide.modelInstructions')}
        </ExternalLink>
      </p>
    </Section>
  )
}

export function ScannerPage() {
  const { t } = useTranslation('scanner')
  const client = useQueryClient()
  const settings = useQuery(scannerOptions(client))
  return (
    <SettingsPageFrame
      title={t('page.title')}
      top={<p>{t('page.intro', { protocol: 'SFTP' })}</p>}
      aside={
        settings.data && (
          <>
            <Connection settings={settings.data} />
            <Guide settings={settings.data} />
          </>
        )
      }
    >
      {settings.isPending && <p role="status">{t('page.loading')}</p>}
      {settings.isError && <FormError message={errorMessage(settings.error)} />}
      {settings.data && (
        <>
          <Accounts settings={settings.data} />
          <Methods settings={settings.data} />
          <LastConnection handshake={settings.data.lastHandshake} />
          {settings.data.hostKeys.length > 0 && (
            <HostKeys settings={settings.data} />
          )}
        </>
      )}
    </SettingsPageFrame>
  )
}
