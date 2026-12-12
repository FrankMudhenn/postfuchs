import {
  accountDeactivateSchema,
  accountListSchema,
  accountSchema,
  displayNameChangeSchema,
  displayNameMaxLength,
  passwordChangeSchema,
  type Account,
  type SessionResponse,
} from '@postfuchs/shared'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useState, type ReactNode, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  CredentialsForm,
  FormError,
  FormField,
  hasFormInput,
  passwordMismatch,
} from '@/components/auth-form'
import { LeaveGuard } from '@/components/leave-guard'
import { useSaveNotice } from '@/components/save-notice'
import { SettingsPageFrame } from '@/components/settings-layout'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import {
  apiFetch,
  errorMessage,
  sessionKey,
  endSignedOutPage,
  useCredentialMutation,
  parseResponse,
} from '@/lib/api'
import { inputIssueText } from '@/lib/input-issues'
import { sendWhenOnline } from '@/lib/offline-write'

const accountsKey = ['accounts'] as const

function AccountSection({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <Card>
      <CardHeader>
        <CardTitle>{title}</CardTitle>
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  )
}

function AccountList({
  ownId,
  onDirtyChange,
  onOwnRemoved,
}: {
  ownId: number
  onDirtyChange: (dirty: boolean) => void
  onOwnRemoved: () => void
}) {
  const { t } = useTranslation(['accounts', 'auth'])
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [confirmId, setConfirmId] = useState<number | null>(null)
  const [error, setError] = useState<string | null>(null)
  const accounts = useQuery({
    queryKey: accountsKey,
    queryFn: async ({ signal }) =>
      parseResponse(
        accountListSchema,
        await apiFetch(client, '/api/accounts', { signal }),
      ),
    retry: false,
  })
  const remove = useCredentialMutation(
    async ({
      id,
      currentPassword,
    }: {
      id: number
      currentPassword: string
    }) => {
      await apiFetch(client, `/api/accounts/${id}`, {
        method: 'DELETE',
        body: { currentPassword },
      })
      if (id !== ownId) void client.invalidateQueries({ queryKey: accountsKey })
    },
  )

  async function handleRemove(
    event: SubmitEvent<HTMLFormElement>,
    account: Account,
  ) {
    event.preventDefault()
    if (remove.isPending) return
    setError(null)
    const anchor = event.nativeEvent.submitter
    const fields = new FormData(event.currentTarget)
    const parsed = accountDeactivateSchema.safeParse({
      currentPassword: fields.get('currentPassword'),
    })
    if (!parsed.success) {
      setError(
        inputIssueText(
          parsed.error.issues[0],
          t('auth:credentials.invalidInput'),
        ),
      )
      return
    }
    try {
      await remove.submit({ id: account.id, ...parsed.data })
      setConfirmId(null)
      onDirtyChange(false)
      notify(
        'ok',
        t('list.remove.success', { username: account.username }),
        anchor,
      )
      if (account.id === ownId) onOwnRemoved()
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  if (accounts.isPending) return <p role="status">{t('list.loading')}</p>
  if (accounts.isError)
    return <FormError message={errorMessage(accounts.error)} />

  return (
    <>
      <ul className="divide-y divide-border">
        {accounts.data.map((account) => (
          <li key={account.id} className="grid gap-2 py-3 first:pt-0 last:pb-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 font-medium wrap-anywhere">
                {account.displayName}
              </span>
              {account.id === ownId && (
                <Badge variant="secondary">{t('list.you')}</Badge>
              )}
            </div>
            <p className="text-sm text-muted-foreground wrap-anywhere">
              {t('list.username', { username: account.username })}
            </p>
            {confirmId === account.id ? (
              <form
                className="grid gap-2"
                onSubmit={(event) => void handleRemove(event, account)}
                onChange={() => onDirtyChange(true)}
                noValidate
              >
                <p className="text-sm wrap-anywhere">
                  {t('list.remove.question', { username: account.username })}
                </p>
                <FormField
                  label={t('auth:credentials.currentPassword')}
                  name="currentPassword"
                  type="password"
                  autoComplete="current-password"
                  disabled={remove.isPending}
                />
                <div className="flex flex-wrap gap-2">
                  <Button
                    type="submit"
                    size="sm"
                    variant="destructive"
                    busy={remove.isPending}
                    busyLabel={t('list.remove.busy')}
                  >
                    {t('list.remove.confirm')}
                  </Button>
                  <Button
                    size="sm"
                    variant="outline"
                    type="button"
                    disabled={remove.isPending}
                    onClick={() => {
                      setConfirmId(null)
                      setError(null)
                      onDirtyChange(false)
                    }}
                  >
                    {t('list.remove.cancel')}
                  </Button>
                </div>
                <FormError message={error} />
              </form>
            ) : (
              <Button
                size="sm"
                variant="outline"
                className="justify-self-start"
                disabled={remove.isPending}
                aria-label={t('list.remove.label', {
                  displayName: account.displayName,
                  username: account.username,
                })}
                onClick={() => {
                  setConfirmId(account.id)
                  setError(null)
                  onDirtyChange(false)
                }}
              >
                {t('list.remove.action')}
              </Button>
            )}
          </li>
        ))}
      </ul>
    </>
  )
}

function AddAccount({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation('accounts')
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const add = useCredentialMutation(
    async (body: {
      username: string
      password: string
      displayName?: string
      currentPassword?: string
    }) =>
      parseResponse(
        accountSchema,
        await apiFetch(client, '/api/accounts', { method: 'POST', body }),
      ),
    {
      onSuccess: () => void client.invalidateQueries({ queryKey: accountsKey }),
    },
  )
  return (
    <CredentialsForm
      submitLabel={t('add.title')}
      mode="add"
      pending={add.isPending}
      busyLabel={t('add.busy')}
      onDirtyChange={onDirtyChange}
      submit={async (body) => {
        const anchor = document.activeElement
        const saved = await add.submit(body)
        notify('ok', t('add.success', { username: saved.username }), anchor)
      }}
    />
  )
}

function ChangeDisplayName({
  account,
  draft,
  setDraft,
}: {
  account: Account
  draft: string | null
  setDraft: (draft: string | null) => void
}) {
  const { t } = useTranslation(['accounts', 'auth', 'common'])
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  const change = useMutation({
    networkMode: 'always',
    mutationFn: async (body: { displayName: string }) =>
      parseResponse(
        accountSchema,
        await sendWhenOnline(() =>
          apiFetch(client, '/api/account/display-name', {
            method: 'PUT',
            body,
          }),
        ),
      ),

    // Every page that names this account ("bezahlt von …") loads it anew.
    // Not awaited: the form is free again before every page has reloaded.
    onSuccess: (saved) => {
      client.setQueryData<SessionResponse>(sessionKey, (current) =>
        current?.account?.id === saved.id
          ? { ...current, account: saved }
          : current,
      )
      setDraft(null)
      void client.invalidateQueries()
    },
  })

  function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (change.isPending) return
    change.reset()
    setError(null)
    const anchor = event.nativeEvent.submitter
    const fields = new FormData(event.currentTarget)
    const parsed = displayNameChangeSchema.safeParse({
      displayName: fields.get('displayName'),
    })
    if (!parsed.success) {
      setError(
        inputIssueText(
          parsed.error.issues[0],
          t('auth:credentials.invalidInput'),
        ),
      )
      return
    }
    change.mutate(parsed.data, {
      onSuccess: () => notify('ok', t('displayName.success'), anchor),
      onError: (error) => setError(errorMessage(error)),
    })
  }

  return (
    <form onSubmit={handleSubmit} noValidate>
      <fieldset disabled={change.isPending} className="grid min-w-0 gap-4">
        <p className="text-sm text-muted-foreground wrap-anywhere">
          {t('displayName.description', { username: account.username })}
        </p>
        <FormField
          label={t('displayName.label')}
          name="displayName"
          autoComplete="name"
          value={draft ?? account.displayName}
          onChange={(event) => {
            const name = event.target.value
            setDraft(name === account.displayName ? null : name)
            change.reset()
          }}
          maxLength={displayNameMaxLength}
        />
        <FormError message={error} />
        <Button
          type="submit"
          busy={change.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {t('displayName.save')}
        </Button>
      </fieldset>
    </form>
  )
}

function ChangePassword({
  onDirtyChange,
}: {
  onDirtyChange: (dirty: boolean) => void
}) {
  const { t } = useTranslation(['accounts', 'auth', 'common'])
  const client = useQueryClient()
  const { notify } = useSaveNotice()
  const [error, setError] = useState<string | null>(null)
  const change = useCredentialMutation(
    (body: { currentPassword: string; newPassword: string }) =>
      apiFetch(client, '/api/account/password', { method: 'PUT', body }),
    // The new session generation needs a new CSRF token.
    {
      onSuccess: () =>
        void client.invalidateQueries({ queryKey: sessionKey, exact: true }),
    },
  )

  async function handleSubmit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault()
    if (change.isPending) return
    change.reset()
    setError(null)
    const form = event.currentTarget
    const anchor = event.nativeEvent.submitter
    const fields = new FormData(form)
    const parsed = passwordChangeSchema.safeParse({
      currentPassword: fields.get('currentPassword'),
      newPassword: fields.get('newPassword'),
    })
    if (!parsed.success) {
      setError(
        inputIssueText(
          parsed.error.issues[0],
          t('auth:credentials.invalidInput'),
        ),
      )
      return
    }
    if (parsed.data.newPassword !== fields.get('repeatPassword')) {
      setError(passwordMismatch())
      return
    }
    try {
      await change.submit(parsed.data)
      form.reset()
      onDirtyChange(false)
      notify('ok', t('password.success'), anchor)
    } catch (error) {
      setError(errorMessage(error))
    }
  }

  return (
    <form
      onSubmit={handleSubmit}
      onChange={(event) => onDirtyChange(hasFormInput(event.currentTarget))}
      noValidate
    >
      <fieldset disabled={change.isPending} className="grid min-w-0 gap-4">
        <FormField
          label={t('password.current')}
          name="currentPassword"
          type="password"
          autoComplete="current-password"
        />
        <FormField
          label={t('password.new')}
          name="newPassword"
          type="password"
          autoComplete="new-password"
        />
        <FormField
          label={t('auth:credentials.repeatPassword')}
          name="repeatPassword"
          type="password"
          autoComplete="new-password"
        />
        <FormError message={error} />
        <Button
          type="submit"
          busy={change.isPending}
          busyLabel={t('common:saveNotice.saving')}
        >
          {t('password.save')}
        </Button>
      </fieldset>
    </form>
  )
}

export function AccountsPage({ account }: { account: Account }) {
  const { t } = useTranslation('accounts')
  const client = useQueryClient()
  const [addDirty, setAddDirty] = useState(false)
  const [removeDirty, setRemoveDirty] = useState(false)
  // Without a draft, the field follows name changes from the session (#92).
  const [displayNameDraft, setDisplayNameDraft] = useState<string | null>(null)
  const displayNameDirty =
    displayNameDraft !== null && displayNameDraft !== account.displayName
  const [passwordDirty, setPasswordDirty] = useState(false)

  function handleOwnRemoved() {
    // The confirmed removal ends the session and reloads the page.
    flushSync(() => {
      setAddDirty(false)
      setRemoveDirty(false)
      setDisplayNameDraft(null)
      setPasswordDirty(false)
    })
    endSignedOutPage(client)
  }

  return (
    <SettingsPageFrame
      title={t('title')}
      aside={
        <>
          <AccountSection title={t('displayName.title')}>
            <ChangeDisplayName
              account={account}
              draft={displayNameDraft}
              setDraft={setDisplayNameDraft}
            />
          </AccountSection>
          <AccountSection title={t('password.title')}>
            <ChangePassword onDirtyChange={setPasswordDirty} />
          </AccountSection>
        </>
      }
    >
      <LeaveGuard
        dirty={addDirty || removeDirty || displayNameDirty || passwordDirty}
      />
      <AccountSection title={t('list.title')}>
        <AccountList
          ownId={account.id}
          onDirtyChange={setRemoveDirty}
          onOwnRemoved={handleOwnRemoved}
        />
      </AccountSection>
      <AccountSection title={t('add.title')}>
        <div className="max-w-md">
          <AddAccount onDirtyChange={setAddDirty} />
        </div>
      </AccountSection>
    </SettingsPageFrame>
  )
}
